// Цикл автомасштабирования облачных серверов Selectel (`CloudScaler`): создание по
// очереди игроков, загрузка до `ready`, удаление в две фазы, пауза после ошибок
// Selectel. Selectel — фейк в памяти (`makeFakeSelectel`), хаб — фейковый (`makeFakeHub`).
import { describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cloudServers,
  Db,
  gameRequirements,
  games,
  LIVE_CLOUD_STATES,
  loadCloudStatus,
  logs,
  ownGames,
  regions,
  saveCloudSettings,
  saveCloudStatus,
  sessions,
  sha256Hex,
  user,
  workerClasses,
  workerCredentials,
  workers,
} from "@cg/db";
import {
  type CloudSettings,
  defaultCloudSettings,
  OWN_APP_ID_MIN,
  type WorkerHardware,
} from "@cg/rpc";
import { seedOwnGame } from "@cg/db/test";
import { eq, inArray } from "drizzle-orm";
import { Effect, Layer, Logger, References } from "effect";
import * as CloudScaler from "../../src/cloud/CloudScaler";
import { type Selectel, SelectelError } from "../../src/cloud/Selectel";
import {
  netProbe,
  stampLines,
  steamProbeHosts,
  userData,
} from "../../src/cloud/userData";
import type { OrchestratorConfig } from "../../src/config";
import {
  at,
  type Env,
  type FakeHub,
  type FakeSelectel,
  fakeInfra,
  insertSession,
  makeFakeSelectel,
  run,
  seedUsers,
  TestOrchestratorConfig,
  versionsWithSteamClient,
} from "../support";

/** Метка установки тестового конфига (хост `publicUrl`). */
const TAG = "game.example.ru";

/** 10:00 UTC — вне окна удаления (50..58). */
const T0 = new Date("2026-12-02T10:00:00.000Z");
/** 10:52 UTC — внутри окна удаления. */
const W = new Date("2026-12-02T10:52:00.000Z");

const runCloud = <A, E>(
  body: (
    hub: FakeHub,
    sel: FakeSelectel,
  ) => Effect.Effect<A, E, Env | Selectel | OrchestratorConfig>,
) => {
  const sel = makeFakeSelectel();
  return run((hub) =>
    body(hub, sel).pipe(
      Effect.provide(Layer.merge(sel.layer, TestOrchestratorConfig)),
    ),
  );
};

/** Класс и регион для облачных серверов + включённые настройки облака. */
const setup = (overrides: Partial<CloudSettings> = {}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [cls] = yield* db
      .insert(workerClasses)
      .values({ name: "RTX 4090", rank: 5 })
      .returning({ id: workerClasses.id });
    const [region] = yield* db
      .insert(regions)
      .values({ code: "msk", name: "Москва" })
      .returning({ id: regions.id });
    const settings: CloudSettings = {
      ...defaultCloudSettings,
      enabled: true,
      minServers: 0,
      maxServers: 1,
      imageId: "img-1",
      classId: cls!.id,
      regionId: region!.id,
      ...overrides,
    };
    yield* saveCloudSettings(settings);
    return settings;
  });

const rows = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.select().from(cloudServers);
  });

const onlyRow = () =>
  Effect.gen(function* () {
    const all = yield* rows();
    expect(all).toHaveLength(1);
    return all[0]!;
  });

const workerRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select().from(workers).where(eq(workers.id, id));
    return row!;
  });

/** Подменить метки консоли строки напрямую (готовая строка не даёт их выставить иначе). */
const setConsoleFields = (
  id: string,
  fields: {
    readonly readyAt?: Date | null;
    readonly consoleReadAt?: Date | null;
    readonly consoleDoneAt?: Date | null;
  },
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.update(cloudServers).set(fields).where(eq(cloudServers.id, id));
  });

const credentialsOf = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(workerCredentials)
      .where(eq(workerCredentials.workerId, id));
    return row!;
  });

/** Steam-сессия `id` в очереди с `stateSince` за 10 с до `T0` (планировщик уже пробовал). */
const waiting = (id: string, userId: string, appId = 570) =>
  insertSession({
    id,
    userId,
    appId,
    createdAt: at(T0, -10),
    stateSince: at(T0, -10),
  });

/**
 * Агент облачного сервера подключился: строка `workers` обновлена, как это
 * делает хаб (`publicIp`, `slots`, версии), и воркер есть в фейковом хабе.
 */
const agentConnects = (
  hub: FakeHub,
  workerId: string,
  opts: {
    readonly steamClient?: boolean;
    readonly sharedLibrary?: "ready" | "unavailable";
  } = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const steamClient = opts.steamClient ?? true;
    yield* db
      .update(workers)
      .set({
        publicIp: "198.51.100.1",
        slots: 1,
        versions: steamClient
          ? versionsWithSteamClient
          : { ...versionsWithSteamClient, steamClientBuiltAt: null },
      })
      .where(eq(workers.id, workerId));
    hub.infos.set(workerId, {
      workerId,
      publicIp: "198.51.100.1",
      slots: 1,
      udpPortBase: 59000,
      roles: ["worker"],
      ...(opts.sharedLibrary === undefined
        ? {}
        : { sharedLibrary: opts.sharedLibrary }),
    });
  });

/** Строка `requested`, как её заводит админка («Добавить сервер сейчас»). */
const requestServer = (name: string, imageId = "img-1") =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .insert(cloudServers)
      .values({ name, state: "requested", imageId, flavorId: "3101" })
      .returning();
    return row!;
  });

/**
 * Облачный сервер, доведённый до `ready` по запросу админки: создание в
 * `start`, ACTIVE и подключение агента — следующие тики.
 */
const readyServer = (hub: FakeHub, sel: FakeSelectel, start: Date) =>
  Effect.gen(function* () {
    yield* requestServer("sel-a1b2c3");
    yield* CloudScaler.tick(start, start);
    const created = yield* onlyRow();
    sel.setStatus(created.osServerId!, "ACTIVE");
    yield* CloudScaler.tick(at(start, 10), start);
    yield* agentConnects(hub, created.workerId!);
    yield* CloudScaler.tick(at(start, 20), start);
    const ready = yield* onlyRow();
    expect(ready.state).toBe("ready");
    return ready;
  });

const GiB = 1024 ** 3;

/** Железо облачного сервера: одна карта на 24 ГиБ. */
const hardware24GiB: WorkerHardware = {
  cpuModel: "Test CPU",
  cpuCores: 8,
  cpuThreads: 16,
  memoryBytes: 64 * GiB,
  gpus: [{ name: "RTX 4090", memoryBytes: 24 * GiB }],
  disks: [],
};

/** Режим общей библиотеки включён. */
const SHARED_ON: CloudSettings["sharedLibrary"] = {
  enabled: true,
  nfsExport: "10.77.0.5:/shares/share-1",
  sizeGb: 1000,
};

const quotaError = new SelectelError({
  kind: "quota",
  message: "Quota exceeded for instances",
  status: 403,
});

describe("userData", () => {
  it("runs install.sh with the code and the public ip, logging to /var/log/cg-install.log", () => {
    const text = userData({
      publicUrl: "https://game.example.ru",
      code: "ABCD2345",
      publicIp: "198.51.100.7",
    });
    expect(text.startsWith("#cloud-config\n")).toBe(true);
    expect(text).toContain("runcmd:");
    expect(text).toContain(
      "curl -fsSL https://game.example.ru/agent/install.sh | bash -s -- ABCD2345 --public-ip 198.51.100.7",
    );
    expect(text).toContain("/var/log/cg-install.log");
    expect(text).toContain("> /dev/ttyS0");
  });

  it("userData passes --shared-library when set", async () => {
    const opts = {
      publicUrl: "https://game.example.ru",
      code: "ABCD2345",
      publicIp: "198.51.100.7",
    };
    // Аргументы install.sh так, как их увидит sh после разбора YAML.
    const installArgs = async (sharedLibrary: string) => {
      const line = userData({ ...opts, sharedLibrary })
        .split("\n")
        .find((l) => l.startsWith("  - '"))!;
      const command = line.slice(5, -1).replaceAll("''", "'");
      const args = /bash -s -- (.*?); echo "cg-net mtu/.exec(command)![1]!;
      const proc = Bun.spawn(["sh", "-c", `printf '%s\\n' ${args}`], {
        stdout: "pipe",
      });
      const out = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      return out.split("\n").slice(0, -1);
    };

    expect(
      userData({ ...opts, sharedLibrary: "10.77.0.5:/shares/share-1" }),
    ).toContain(
      "bash -s -- ABCD2345 --public-ip 198.51.100.7 --shared-library ''10.77.0.5:/shares/share-1''",
    );
    expect(await installArgs("10.77.0.5:/shares/share-1")).toEqual([
      "ABCD2345",
      "--public-ip",
      "198.51.100.7",
      "--shared-library",
      "10.77.0.5:/shares/share-1",
    ]);
    // Адрес хранилища — одно слово для sh, даже с кавычками и `;` внутри.
    const hostile = "10.77.0.5:/x'; touch /tmp/cg-pwned; echo '$(id)";
    expect((await installArgs(hostile)).at(-1)).toBe(hostile);
  });

  it("omits it otherwise", () => {
    const text = userData({
      publicUrl: "https://game.example.ru",
      code: "ABCD2345",
      publicIp: "198.51.100.7",
    });
    expect(text).not.toContain("--shared-library");
  });

  it("stamps every install log line with the UTC time before the console and the log file", async () => {
    const text = userData({
      publicUrl: "https://game.example.ru",
      code: "ABCD2345",
      publicIp: "198.51.100.7",
    });
    expect(text).toContain(
      `2>&1 | ${stampLines.replaceAll("'", "''")} | tee -a /var/log/cg-install.log`,
    );
    const proc = Bun.spawn(
      ["sh", "-c", `printf '%s\\n%s' 'one \\t%s' two | ${stampLines}`],
      { stdout: "pipe" },
    );
    const out = await new Response(proc.stdout).text();
    expect(out).toMatch(/^\d\d:\d\d:\d\d one \\t%s\n\d\d:\d\d:\d\d two\n$/);
  });

  it("installs the docker compose plugin from the Selectel mirror, then Yandex, then the main server, before install.sh", () => {
    const text = userData({
      publicUrl: "https://game.example.ru",
      code: "ABCD2345",
      publicIp: "198.51.100.7",
    });
    const deb =
      "dists/noble/pool/stable/amd64/docker-compose-plugin_5.8.1-1~ubuntu.24.04~noble_amd64.deb";
    const guard = text.indexOf("docker compose version >/dev/null 2>&1 ||");
    const selectel = text.indexOf(
      `https://mirror.selectel.ru/3rd-party/docker/${deb}`,
    );
    const yandex = text.indexOf(
      `https://mirror.yandex.ru/mirrors/docker/${deb}`,
    );
    const main = text.indexOf("https://game.example.ru/agent/docker-compose");
    const install = text.indexOf("/agent/install.sh");
    expect(guard).toBeGreaterThan(-1);
    expect(selectel).toBeGreaterThan(guard);
    expect(yandex).toBeGreaterThan(selectel);
    expect(main).toBeGreaterThan(yandex);
    expect(install).toBeGreaterThan(main);
    // Пакет с зеркала проверяется по SHA256 из Packages репозитория Docker.
    expect(text).toContain(
      "9929835b00e60dadf2e8e7b843c2cd3fc3920cc3ea7148db4d1f15c9287eae10",
    );
    expect(text).toContain("sha256sum -c");
    // Бинарник достаётся из .deb без dpkg -i (на свежей Ubuntu dpkg держат
    // автообновления) и без apt (репозитории Docker/NVIDIA из Selectel недоступны).
    expect(text).toContain("dpkg-deb --fsys-tarfile");
    expect(text).not.toContain("apt-get");
    expect(text).not.toContain("dpkg -i");
  });

  it("probes Steam Cloud and CDN hosts after install.sh, from the host and from the sessions network", async () => {
    const text = userData({
      publicUrl: "https://game.example.ru",
      code: "ABCD2345",
      publicIp: "198.51.100.7",
    });
    expect(text.indexOf("cg-net")).toBeGreaterThan(
      text.indexOf("/agent/install.sh"),
    );
    expect(steamProbeHosts).toContain("steamcloudsweden.blob.core.windows.net");
    expect(steamProbeHosts).toContain(
      "steamcloud-finland.storage.googleapis.com",
    );
    // Финальная строка-маркер — по ней цикл автомасштабирования
    // понимает, что пробу можно перестать дочитывать после `ready`.
    expect(netProbe().trim().endsWith('echo "cg-net done"')).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), "cg-netprobe-"));
    try {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const tool = (name: string, body: string) =>
        writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      // Хранилища Steam Cloud висят по таймауту (как наблюдалось на проде), остальное отвечает.
      tool(
        "curl",
        `case "$*" in *blob.core.windows.net*) printf '000 dns=0.01 tcp=0.05 tls=0.000 total=15.0'; exit 28;; esac
printf '200 dns=0.01 tcp=0.02 tls=0.05 total=0.10'`,
      );
      // docker: сеть сессий есть; run выполняет переданный sh -c прямо тут.
      tool(
        "docker",
        `[ "$1" = network ] && exit 0
[ "$1" = run ] || exit 1
echo "$*" > "${dir}/docker-run"
while [ "$1" != -c ]; do shift; done
shift; exec sh -c "$@"`,
      );
      tool(
        "ip",
        `printf '1: lo: <LOOPBACK> mtu 65536 qdisc noqueue\\n2: eth0: <UP> mtu 1450 qdisc fq\\n3: br-cg: <UP> mtu 1500 qdisc noqueue\\n9: veth1@if8: <UP> mtu 1500 qdisc noqueue\\n'`,
      );
      const envFile = join(dir, ".env");
      writeFileSync(
        envFile,
        "CG_TOKEN=secret\nSESSION_IMAGE=reg/cg-session:595-v1\n",
      );

      const proc = Bun.spawn(["sh", "-c", netProbe(envFile)], {
        stdout: "pipe",
        env: { PATH: `${bin}:/usr/bin:/bin` },
      });
      const out = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      const lines = out.trim().split("\n");

      expect(lines).toContain("cg-net mtu eth0=1450 br-cg=1500");
      expect(lines).toContain(
        "cg-net host steamcloudsweden.blob.core.windows.net 000 dns=0.01 tcp=0.05 tls=0.000 total=15.0 exit=28",
      );
      expect(lines).toContain(
        "cg-net session steamcloud-finland.storage.googleapis.com 200 dns=0.01 tcp=0.02 tls=0.05 total=0.10 exit=0",
      );
      for (const where of ["host", "session"])
        expect(
          lines.filter((l) => l.startsWith(`cg-net ${where} `)),
        ).toHaveLength(steamProbeHosts.length);
      // Последняя строка — маркер конца пробы: по ней цикл
      // автомасштабирования перестаёт дочитывать консоль после `ready`.
      expect(lines[lines.length - 1]).toBe("cg-net done");
      // Контейнер — образ сессии из .env, в сети сессий; секреты .env наружу не попадают.
      const run = readFileSync(join(dir, "docker-run"), "utf8");
      expect(run).toContain("--network cg-sessions");
      expect(run).toContain("reg/cg-session:595-v1");
      expect(out).not.toContain("secret");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CloudScaler.tick", () => {
  it("creates a server for a waiting player: worker row, fip, user_data with code and ip", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        const settings = yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");

        yield* CloudScaler.tick(T0, T0);

        const row = yield* onlyRow();
        expect(row.state).toBe("creating");
        expect(row.workerId).toMatch(/^sel-[0-9a-f]{6}$/);
        expect(row.name).toBe(row.workerId!);
        expect(row.imageId).toBe("img-1");
        expect(row.flavorId).toBe(settings.flavorId);

        expect(sel.state.servers.size).toBe(1);
        const server = [...sel.state.servers.values()][0]!;
        expect(row.osServerId).toBe(server.id);
        expect(server.metadata).toEqual({
          "cg-managed": TAG,
          "cg-server": row.id,
        });
        expect(server.request).toMatchObject({
          name: row.name,
          imageId: "img-1",
          flavorId: settings.flavorId,
          volumeGb: settings.volumeGb,
          volumeType: settings.volumeType,
          zone: "ru-6a",
          networkId: fakeInfra.networkId,
          securityGroupId: fakeInfra.securityGroupId,
        });

        const fip = sel.state.fips.get(row.floatingIpId!)!;
        expect(fip.tag).toBe(TAG);
        expect(row.publicIp).toBe(fip.address);
        expect(server.request.userData).toContain(`--public-ip ${fip.address}`);
        const code = /bash -s -- (\S+) --public-ip/.exec(
          server.request.userData,
        )?.[1];
        expect(code).toBeDefined();
        const creds = yield* credentialsOf(row.workerId!);
        expect(creds.enrollCodeHash).toBe(sha256Hex(code!));
        expect(creds.enrollExpiresAt).not.toBeNull();

        const worker = yield* workerRow(row.workerId!);
        expect(worker.classId).toBe(settings.classId);
        expect(worker.regionId).toBe(settings.regionId);

        const status = yield* loadCloudStatus;
        expect(status.infra).toEqual(fakeInfra);
        expect(status.floatingIpQuota).toBe(12);
        expect(status.error).toBeNull();

        // Создающийся сервер уже считается свободным местом — второго нет.
        yield* CloudScaler.tick(at(T0, 5), T0);
        expect(yield* rows()).toHaveLength(1);
        expect(sel.callsOf("createServer")).toHaveLength(1);
        expect(sel.callsOf("ensureInfra")).toHaveLength(1);
      }),
    ));

  it("createServer records shared mode from settings", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        const settings = yield* setup({ maxServers: 2 });
        yield* requestServer("sel-local1");
        yield* CloudScaler.tick(T0, T0);
        const local = yield* onlyRow();
        expect(local.sharedLibrary).toBe(false);

        yield* saveCloudSettings({ ...settings, sharedLibrary: SHARED_ON });
        yield* requestServer("sel-share1");
        yield* CloudScaler.tick(at(T0, 5), T0);
        const all = yield* rows();
        const shared = all.find((r) => r.name === "sel-share1")!;
        expect(shared.sharedLibrary).toBe(true);
        expect(all.find((r) => r.id === local.id)!.sharedLibrary).toBe(false);
        const request = (name: string) =>
          [...sel.state.servers.values()].find((s) => s.request.name === name)!
            .request.userData;
        expect(request("sel-share1")).toContain(
          "--shared-library ''10.77.0.5:/shares/share-1''",
        );
        expect(request("sel-local1")).not.toContain("--shared-library");

        // Режим запоминается при создании: выключение настройки строку не меняет.
        yield* saveCloudSettings(settings);
        yield* CloudScaler.tick(at(T0, 10), T0);
        expect(
          (yield* rows()).find((r) => r.id === shared.id)!.sharedLibrary,
        ).toBe(true);
      }),
    ));

  it("fails a shared-mode server whose agent reports unavailable", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ sharedLibrary: SHARED_ON });
        yield* requestServer("sel-a1b2c3");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        sel.setStatus(created.osServerId!, "ACTIVE");
        yield* CloudScaler.tick(at(T0, 10), T0);
        expect((yield* onlyRow()).state).toBe("booting");

        yield* agentConnects(hub, created.workerId!, {
          sharedLibrary: "unavailable",
        });
        yield* CloudScaler.tick(at(T0, 20), T0);
        const failed = yield* onlyRow();
        expect(failed.state).toBe("failed");
        expect(failed.error).toBe("Общая библиотека недоступна");
        expect((yield* workerRow(created.workerId!)).draining).toBe(true);
        // Как не поднявшийся сервер: пауза перед следующим заказом и причина в статусе.
        const status = yield* loadCloudStatus;
        expect(status.createFailures).toBe(1);
        expect(status.pausedUntil).toBe(at(T0, 20 + 30).toISOString());
        expect(status.error).toBe("Общая библиотека недоступна");
        expect(status.errorKind).toBe("api");

        yield* CloudScaler.tick(at(T0, 30), T0);
        expect((yield* onlyRow()).state).toBe("deleted");
        expect(sel.state.servers.has(created.osServerId!)).toBe(false);
      }),
    ));

  it("fails a shared-mode server whose agent sends no sharedLibrary", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ sharedLibrary: SHARED_ON });
        yield* requestServer("sel-a1b2c3");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        sel.setStatus(created.osServerId!, "ACTIVE");
        yield* CloudScaler.tick(at(T0, 10), T0);
        yield* agentConnects(hub, created.workerId!);
        yield* CloudScaler.tick(at(T0, 20), T0);
        const failed = yield* onlyRow();
        expect(failed.state).toBe("failed");
        expect(failed.error).toBe("Общая библиотека недоступна");
      }),
    ));

  it("shared-mode server becomes ready with the library, fails once it reports unavailable", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ sharedLibrary: SHARED_ON });
        yield* requestServer("sel-a1b2c3");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        sel.setStatus(created.osServerId!, "ACTIVE");
        yield* CloudScaler.tick(at(T0, 10), T0);
        yield* agentConnects(hub, created.workerId!, {
          sharedLibrary: "ready",
        });
        yield* CloudScaler.tick(at(T0, 20), T0);
        expect((yield* onlyRow()).state).toBe("ready");
        yield* CloudScaler.tick(at(T0, 30), T0);
        expect((yield* onlyRow()).state).toBe("ready");

        // Агент переподключился, а хранилище не смонтировано.
        yield* agentConnects(hub, created.workerId!, {
          sharedLibrary: "unavailable",
        });
        yield* CloudScaler.tick(at(T0, 40), T0);
        const failed = yield* onlyRow();
        expect(failed.state).toBe("failed");
        expect(failed.error).toBe("Общая библиотека недоступна");
      }),
    ));

  it("keeps a local-mode server whose agent has no sharedLibrary", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        expect(ready.sharedLibrary).toBe(false);
        expect(hub.infos.get(ready.workerId!)!.sharedLibrary).toBeUndefined();
        yield* CloudScaler.tick(at(T0, 30), T0);
        const kept = yield* onlyRow();
        expect(kept.state).toBe("ready");
        expect(kept.error).toBeNull();
      }),
    ));

  it("active server gets fip and becomes booting, then ready when agent connects with steam client", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();

        // Ещё строится — ничего не меняется.
        yield* CloudScaler.tick(at(T0, 10), T0);
        expect((yield* onlyRow()).state).toBe("creating");

        sel.setStatus(created.osServerId!, "ACTIVE");
        yield* CloudScaler.tick(at(T0, 30), T0);
        const booting = yield* onlyRow();
        expect(booting.state).toBe("booting");
        expect(booting.activeAt?.toISOString()).toBe(at(T0, 30).toISOString());
        const server = sel.state.servers.get(created.osServerId!)!;
        const volumeId = server.volumeIds[0]!;
        expect(booting.volumeId).toBe(volumeId);
        expect(sel.state.fips.get(created.floatingIpId!)!.portId).toBe(
          `port-${created.osServerId}`,
        );
        expect(sel.state.volumes.get(volumeId)!.metadata).toEqual({
          "cg-managed": TAG,
          "cg-server": created.id,
        });

        // Пауза после прошлых ошибок — сбросится, когда сервер станет готов.
        const status = yield* loadCloudStatus;
        yield* saveCloudStatus({
          ...status,
          createFailures: 2,
          pausedUntil: at(T0, 20).toISOString(),
          error: "Quota exceeded",
        });

        yield* CloudScaler.tick(at(T0, 40), T0);
        expect((yield* onlyRow()).state).toBe("booting");

        // Агент на связи, но шаблон клиента Steam не собран — ещё не готов.
        yield* agentConnects(hub, created.workerId!, { steamClient: false });
        yield* CloudScaler.tick(at(T0, 50), T0);
        expect((yield* onlyRow()).state).toBe("booting");

        yield* agentConnects(hub, created.workerId!);
        yield* CloudScaler.tick(at(T0, 60), T0);
        const ready = yield* onlyRow();
        expect(ready.state).toBe("ready");
        expect(ready.readyAt?.toISOString()).toBe(at(T0, 60).toISOString());
        const after = yield* loadCloudStatus;
        expect(after.createFailures).toBe(0);
        expect(after.pausedUntil).toBeNull();
        expect(after.error).toBeNull();
      }),
    ));

  it("server stuck before ACTIVE fails after 3 min and is deleted with volume and ip", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        const volumeId = sel.state.servers.get(created.osServerId!)!
          .volumeIds[0]!;

        yield* CloudScaler.tick(at(T0, 170), T0);
        expect((yield* onlyRow()).state).toBe("creating");

        yield* CloudScaler.tick(at(T0, 185), T0);
        const failed = (yield* rows()).find((r) => r.id === created.id)!;
        expect(failed.state).toBe("failed");
        expect(failed.error).toContain("ACTIVE");
        const paused = yield* loadCloudStatus;
        expect(paused.createFailures).toBe(1);
        expect(paused.pausedUntil).toBe(at(T0, 185 + 30).toISOString());

        // Nova удаляет асинхронно: пока сервер есть, диск и IP не трогаем,
        // но id диска уже записан в строку (без метки он потерялся бы).
        sel.state.deleteDelayed = true;
        yield* CloudScaler.tick(at(T0, 190), T0);
        const deleting = (yield* rows()).find((r) => r.id === created.id)!;
        expect(deleting.state).not.toBe("deleted");
        expect(deleting.volumeId).toBe(volumeId);
        expect(sel.callsOf("deleteServer")).toEqual([[created.osServerId]]);
        expect(sel.callsOf("deleteVolume")).toHaveLength(0);
        expect(sel.state.fips.has(created.floatingIpId!)).toBe(true);

        sel.state.deleteDelayed = false;
        yield* CloudScaler.tick(at(T0, 195), T0);
        const deleted = (yield* rows()).find((r) => r.id === created.id)!;
        expect(deleted.state).toBe("deleted");
        expect(deleted.deletedAt?.toISOString()).toBe(
          at(T0, 195).toISOString(),
        );
        expect(deleted.error).toContain("ACTIVE");
        expect(sel.state.servers.has(created.osServerId!)).toBe(false);
        expect(sel.state.volumes.has(volumeId)).toBe(false);
        expect(sel.state.fips.has(created.floatingIpId!)).toBe(false);
        const creds = yield* credentialsOf(created.workerId!);
        expect(creds.revokedAt).not.toBeNull();
        expect(creds.enrollCodeHash).toBeNull();
        expect((yield* workerRow(created.workerId!)).draining).toBe(true);
      }),
    ));

  it("server in ERROR fails with the Selectel fault", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        sel.setStatus(created.osServerId!, "ERROR", "No valid host was found");
        yield* CloudScaler.tick(at(T0, 10), T0);
        const failed = (yield* rows()).find((r) => r.id === created.id)!;
        expect(failed.state).toBe("failed");
        expect(failed.error).toContain("No valid host");
        // Асинхронный сбой — та же пауза, что и у синхронного;
        // «No valid host» — нет мощностей (`capacity`).
        const status = yield* loadCloudStatus;
        expect(status.createFailures).toBe(1);
        expect(status.pausedUntil).toBe(at(T0, 10 + 30).toISOString());
        expect(status.errorKind).toBe("capacity");
        expect(status.error).toBe(
          "В Selectel нет свободных серверов этой конфигурации (зона ru-6a)",
        );
      }),
    ));

  it("server in ERROR with another fault pauses creation as an api error", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        const status0 = yield* loadCloudStatus;
        yield* saveCloudStatus({ ...status0, createFailures: 1 });
        sel.setStatus(
          created.osServerId!,
          "ERROR",
          "Build of instance aborted",
        );
        yield* CloudScaler.tick(at(T0, 10), T0);
        const status = yield* loadCloudStatus;
        expect(status.createFailures).toBe(2);
        expect(status.pausedUntil).toBe(at(T0, 10 + 60).toISOString());
        expect(status.errorKind).toBe("api");
        // Во время паузы игрок всё ещё ждёт, но новый сервер не заказывается.
        yield* CloudScaler.tick(at(T0, 20), T0);
        expect(sel.callsOf("createServer")).toHaveLength(1);
      }),
    ));

  it("agent not connected 10 min after ACTIVE → failed, deleted", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        sel.setStatus(created.osServerId!, "ACTIVE");
        yield* CloudScaler.tick(at(T0, 30), T0);
        const volumeId = (yield* onlyRow()).volumeId!;

        yield* CloudScaler.tick(at(T0, 30 + 590), T0);
        expect((yield* onlyRow()).state).toBe("booting");

        yield* CloudScaler.tick(at(T0, 30 + 605), T0);
        const failed = (yield* rows()).find((r) => r.id === created.id)!;
        expect(failed.state).toBe("failed");
        expect(failed.error).toContain("агент не подключился");
        const paused = yield* loadCloudStatus;
        expect(paused.createFailures).toBe(1);
        expect(paused.pausedUntil).toBe(at(T0, 30 + 605 + 30).toISOString());

        yield* CloudScaler.tick(at(T0, 30 + 610), T0);
        const deleted = (yield* rows()).find((r) => r.id === created.id)!;
        expect(deleted.state).toBe("deleted");
        expect(sel.state.servers.has(created.osServerId!)).toBe(false);
        expect(sel.state.volumes.has(volumeId)).toBe(false);
        expect(sel.state.fips.has(created.floatingIpId!)).toBe(false);
        expect(
          (yield* credentialsOf(created.workerId!)).revokedAt,
        ).not.toBeNull();
      }),
    ));

  it("idle server is drained in the window and deleted only on the next tick", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);

        yield* CloudScaler.tick(W, W);
        const draining = yield* onlyRow();
        expect(draining.state).toBe("draining");
        expect(draining.drainingAt?.toISOString()).toBe(W.toISOString());
        expect((yield* workerRow(ready.workerId!)).draining).toBe(true);
        expect(sel.callsOf("deleteServer")).toHaveLength(0);

        yield* CloudScaler.tick(at(W, 5), W);
        expect(sel.callsOf("deleteServer")).toEqual([[ready.osServerId]]);
        const deleted = yield* onlyRow();
        expect(deleted.state).toBe("deleted");
        expect(deleted.deletingAt?.toISOString()).toBe(at(W, 5).toISOString());
        expect(sel.state.servers.size).toBe(0);
        expect(sel.state.volumes.size).toBe(0);
        expect(sel.state.fips.size).toBe(0);
        expect(
          (yield* credentialsOf(ready.workerId!)).revokedAt,
        ).not.toBeNull();
      }),
    ));

  it("disabled cloud still drains an idle ready server in the window, then deletes it", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        // Облако выключили при живом сервере — он не должен простаивать за деньги.
        const settings = yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        yield* saveCloudSettings({ ...settings, enabled: false });

        yield* CloudScaler.tick(at(T0, 60), T0);
        expect((yield* onlyRow()).state).toBe("ready");

        yield* CloudScaler.tick(W, T0);
        expect((yield* onlyRow()).state).toBe("draining");
        expect((yield* workerRow(ready.workerId!)).draining).toBe(true);

        yield* CloudScaler.tick(at(W, 5), T0);
        expect((yield* onlyRow()).state).toBe("deleted");
        expect(sel.callsOf("deleteServer")).toEqual([[ready.osServerId]]);
      }),
    ));

  it("session placed after drain mark keeps the server", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        const ready = yield* readyServer(hub, sel, T0);

        yield* CloudScaler.tick(W, W);
        expect((yield* onlyRow()).state).toBe("draining");

        // Планировщик успел разместить сессию до пометки «на обслуживании».
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: ready.workerId!,
          slot: 0,
        });

        yield* CloudScaler.tick(at(W, 5), W);
        const kept = yield* onlyRow();
        expect(kept.state).toBe("ready");
        expect(kept.drainingAt).toBeNull();
        expect((yield* workerRow(ready.workerId!)).draining).toBe(false);
        expect(sel.callsOf("deleteServer")).toHaveLength(0);

        // Пока занят — в окне его больше не трогают.
        yield* CloudScaler.tick(at(W, 10), W);
        expect((yield* onlyRow()).state).toBe("ready");
        expect(sel.callsOf("deleteServer")).toHaveLength(0);
      }),
    ));

  it("admin delete request waits while the server is busy, then deletes", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup({ minServers: 1 });
        yield* seedUsers("u1");
        const ready = yield* readyServer(hub, sel, T0);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: ready.workerId!,
          slot: 0,
        });
        yield* db
          .update(cloudServers)
          .set({ deleteRequestedAt: at(T0, 30) })
          .where(eq(cloudServers.id, ready.id));

        yield* CloudScaler.tick(at(T0, 35), T0);
        expect((yield* onlyRow()).state).toBe("ready");

        // Освободился — вне окна и минимума: «на обслуживание», затем удаление.
        yield* db
          .update(sessions)
          .set({ state: "ended", slotReleasedAt: at(T0, 38) })
          .where(eq(sessions.id, "s1"));
        yield* CloudScaler.tick(at(T0, 40), T0);
        expect((yield* rows()).find((r) => r.id === ready.id)!.state).toBe(
          "draining",
        );
        yield* CloudScaler.tick(at(T0, 45), T0);
        expect((yield* rows()).find((r) => r.id === ready.id)!.state).toBe(
          "deleted",
        );
        expect(sel.callsOf("deleteServer")).toEqual([[ready.osServerId]]);
      }),
    ));

  it("selectel quota error pauses creation with growing backoff", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ maxServers: 2 });
        yield* seedUsers("u1", "u2", "u3");
        yield* waiting("s1", "u1");
        yield* waiting("s2", "u2");
        yield* waiting("s3", "u3");
        sel.fail("createServer", quotaError);

        const liveCount = () =>
          rows().pipe(
            Effect.map(
              (all) =>
                all.filter((r) => LIVE_CLOUD_STATES.includes(r.state)).length,
            ),
          );

        const attempts: Array<[Date, number]> = [
          [T0, 30],
          [at(T0, 31), 60],
          [at(T0, 92), 120],
        ];
        for (const [i, [when, pauseSeconds]] of attempts.entries()) {
          yield* CloudScaler.tick(when, T0);
          expect(sel.callsOf("createServer")).toHaveLength(i + 1);
          const status = yield* loadCloudStatus;
          expect(status.createFailures).toBe(i + 1);
          expect(status.pausedUntil).toBe(at(when, pauseSeconds).toISOString());
          expect(status.error).toContain("Quota exceeded");
          expect(yield* liveCount()).toBeLessThanOrEqual(2);

          // Во время паузы новых попыток нет, а проваленная строка удаляется.
          yield* CloudScaler.tick(at(when, 10), T0);
          expect(sel.callsOf("createServer")).toHaveLength(i + 1);
          expect(yield* liveCount()).toBe(0);
        }

        const all = yield* rows();
        expect(all).toHaveLength(3);
        expect(all.every((r) => r.state === "deleted")).toBe(true);
        expect(all.every((r) => r.error?.includes("Quota exceeded"))).toBe(
          true,
        );
        expect(sel.state.fips.size).toBe(0);
        expect(sel.state.servers.size).toBe(0);
        for (const row of all)
          expect(
            (yield* credentialsOf(row.workerId!)).revokedAt,
          ).not.toBeNull();
      }),
    ));

  it("backoff is capped at 10 minutes", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        const status = yield* loadCloudStatus;
        yield* saveCloudStatus({ ...status, createFailures: 7 });
        sel.fail("createFloatingIp", quotaError);
        yield* CloudScaler.tick(T0, T0);
        const after = yield* loadCloudStatus;
        expect(after.createFailures).toBe(8);
        expect(after.pausedUntil).toBe(at(T0, 600).toISOString());
        expect((yield* onlyRow()).state).toBe("failed");
      }),
    ));

  it("capacity backoff is capped at 5 minutes", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        const status = yield* loadCloudStatus;
        yield* saveCloudStatus({ ...status, createFailures: 7 });
        sel.fail(
          "createServer",
          new SelectelError({
            kind: "capacity",
            message:
              "No valid host was found. There are not enough hosts available.",
            status: 500,
          }),
        );
        yield* CloudScaler.tick(T0, T0);
        const after = yield* loadCloudStatus;
        expect(after.createFailures).toBe(8);
        expect(after.pausedUntil).toBe(at(T0, 300).toISOString());
        expect(after.errorKind).toBe("capacity");
        expect(after.error).toContain("нет свободных серверов");
      }),
    ));

  it("requested row from admin is created even without demand", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const requested = yield* requestServer("sel-0a0b0c");

        yield* CloudScaler.tick(T0, T0);

        const row = yield* onlyRow();
        expect(row.id).toBe(requested.id);
        expect(row.state).toBe("creating");
        expect(row.workerId).toBe("sel-0a0b0c");
        expect(row.osServerId).not.toBeNull();
        expect(sel.state.servers.size).toBe(1);
        const server = [...sel.state.servers.values()][0]!;
        expect(server.metadata["cg-server"]).toBe(requested.id);
        expect(
          (yield* credentialsOf("sel-0a0b0c")).enrollCodeHash,
        ).not.toBeNull();
      }),
    ));

  it("requested row above the maximum is failed, not created", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ maxServers: 0 });
        const requested = yield* requestServer("sel-0a0b0c");
        yield* CloudScaler.tick(T0, T0);
        const row = (yield* rows()).find((r) => r.id === requested.id)!;
        expect(["failed", "deleted"]).toContain(row.state);
        expect(row.error).toContain("максимум");
        expect(sel.callsOf("createServer")).toHaveLength(0);
      }),
    ));

  it("missing image id reports error and creates nothing", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ imageId: "" });
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");

        yield* CloudScaler.tick(T0, T0);

        expect(yield* rows()).toHaveLength(0);
        expect(sel.callsOf("createFloatingIp")).toHaveLength(0);
        expect(sel.callsOf("createServer")).toHaveLength(0);
        const status = yield* loadCloudStatus;
        expect(status.error).toContain("образ");
      }),
    ));

  it("очередь своей игры при min=0 создаёт сервер", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* seedOwnGame({
          appId: OWN_APP_ID_MIN,
          slug: "soh",
          name: "Ship of Harkinian",
          published: true,
        });
        yield* waiting("s1", "u1", OWN_APP_ID_MIN);

        yield* CloudScaler.tick(T0, T0);

        expect((yield* onlyRow()).state).toBe("creating");
        expect(sel.callsOf("createServer")).toHaveLength(1);
      }),
    ));

  it("своя игра без готового пакета текущей версии — не спрос", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const settings = yield* setup();
        yield* seedUsers("u1");
        // Версия указана, но строки пакета нет: облачному серверу нечего разложить.
        yield* db
          .insert(games)
          .values({ appId: OWN_APP_ID_MIN, name: "Ship of Harkinian" });
        yield* db.insert(ownGames).values({
          appId: OWN_APP_ID_MIN,
          slug: "soh",
          version: "1",
          published: true,
        });
        yield* waiting("s1", "u1", OWN_APP_ID_MIN);

        expect(yield* CloudScaler.waitingDemand(T0, settings.classId)).toBe(0);
        yield* CloudScaler.tick(T0, T0);

        expect(yield* rows()).toHaveLength(0);
        expect(sel.callsOf("createServer")).toHaveLength(0);
      }),
    ));

  it("неопубликованная своя игра: спрос — сессия админа, не игрока", () =>
    runCloud(() =>
      Effect.gen(function* () {
        const db = yield* Db;
        const settings = yield* setup();
        yield* seedUsers("u-player", "u-admin");
        yield* db
          .update(user)
          .set({ role: "admin" })
          .where(eq(user.id, "u-admin"));
        yield* seedOwnGame({
          appId: OWN_APP_ID_MIN,
          slug: "soh",
          name: "Ship of Harkinian",
          published: false,
        });
        // Игру сняли с публикации, пока игрок ждал в очереди.
        yield* waiting("s-player", "u-player", OWN_APP_ID_MIN);
        expect(yield* CloudScaler.waitingDemand(T0, settings.classId)).toBe(0);

        yield* waiting("s-admin", "u-admin", OWN_APP_ID_MIN);
        expect(yield* CloudScaler.waitingDemand(T0, settings.classId)).toBe(1);
      }),
    ));

  it("fresh, blocked and stopped queue entries are not demand; a free connected slot covers a waiting one", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup({ maxServers: 3 });
        yield* seedUsers("u1", "u2", "u3", "u4");
        // Только что в очереди — планировщик ещё не пробовал.
        yield* insertSession({
          id: "s1",
          userId: "u1",
          stateSince: at(T0, -1),
        });
        // Пользователь заблокирован.
        yield* waiting("s2", "u2");
        yield* db
          .update(user)
          .set({ blockedAt: at(T0, -100) })
          .where(eq(user.id, "u2"));
        // Игрок уже попросил остановить.
        yield* insertSession({
          id: "s3",
          userId: "u3",
          stateSince: at(T0, -10),
          stopRequestedAt: at(T0, -5),
        });
        expect(yield* CloudScaler.waitingDemand(T0, null)).toBe(0);

        yield* waiting("s4", "u4");
        expect(yield* CloudScaler.waitingDemand(T0, null)).toBe(1);

        // Свой подключённый сервер с классом, шаблоном Steam и свободным местом.
        const [cls] = yield* db
          .select({ id: workerClasses.id })
          .from(workerClasses);
        yield* db.insert(workers).values({
          id: "own-1",
          publicIp: "203.0.113.9",
          slots: 2,
          classId: cls!.id,
          versions: versionsWithSteamClient,
        });
        hub.infos.set("own-1", {
          workerId: "own-1",
          publicIp: "203.0.113.9",
          slots: 2,
          udpPortBase: 59000,
          roles: ["worker"],
        });
        // У пользователя одна активная сессия — свежая из очереди уходит.
        yield* db.delete(sessions).where(inArray(sessions.id, ["s1"]));
        yield* insertSession({
          id: "busy",
          userId: "u1",
          state: "playing",
          workerId: "own-1",
          slot: 0,
        });
        expect(yield* CloudScaler.freeSlots()).toBe(1);

        yield* CloudScaler.tick(T0, T0);
        expect(yield* rows()).toHaveLength(0);
        expect(sel.callsOf("createServer")).toHaveLength(0);
      }),
    ));

  it("reserved slot is not free, and the session holding it is not demand", () =>
    runCloud((hub) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup({ maxServers: 3 });
        yield* seedUsers("u1", "u2");
        const [cls] = yield* db
          .select({ id: workerClasses.id })
          .from(workerClasses);
        yield* db.insert(workers).values({
          id: "own-1",
          publicIp: "203.0.113.9",
          slots: 2,
          classId: cls!.id,
          versions: versionsWithSteamClient,
        });
        hub.infos.set("own-1", {
          workerId: "own-1",
          publicIp: "203.0.113.9",
          slots: 2,
          udpPortBase: 59000,
          roles: ["worker"],
        });
        expect(yield* CloudScaler.freeSlots()).toBe(2);

        // s1 качает игру на own-1 под резервом слота 0 — слот не свободен.
        yield* db.insert(sessions).values({
          id: "s1",
          userId: "u1",
          appId: 570,
          state: "installing",
          reservedWorkerId: "own-1",
          reservedSlot: 0,
          createdAt: at(T0, -10),
          stateSince: at(T0, -10),
        });
        expect(yield* CloudScaler.freeSlots()).toBe(1);

        // s2 игру уже скачал и снова в очереди со своим резервом: место у
        // него есть — это не спрос на новый сервер.
        yield* db.insert(sessions).values({
          id: "s2",
          userId: "u2",
          appId: 570,
          state: "queued",
          reservedWorkerId: "own-1",
          reservedSlot: 1,
          createdAt: at(T0, -10),
          stateSince: at(T0, -10),
        });
        expect(yield* CloudScaler.freeSlots()).toBe(0);
        expect(yield* CloudScaler.waitingDemand(T0, null)).toBe(0);

        // Сессия кончилась — резерв гаснет сам.
        yield* db
          .update(sessions)
          .set({ state: "ended" })
          .where(inArray(sessions.id, ["s1", "s2"]));
        expect(yield* CloudScaler.freeSlots()).toBe(2);
      }),
    ));

  it("not configured Selectel reports an error and does not throw", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        const notConfigured = new SelectelError({
          kind: "notConfigured",
          message: "Selectel: нет учётных данных",
          status: null,
        });
        for (const method of [
          "tokenExpiresAt",
          "ensureInfra",
          "createFloatingIp",
          "createServer",
        ] as const)
          sel.fail(method, notConfigured);

        yield* CloudScaler.tick(T0, T0);

        expect(yield* rows()).toHaveLength(0);
        const status = yield* loadCloudStatus;
        expect(status.error).toContain("нет учётных данных");
        expect(status.checkedAt).toBe(T0.toISOString());
      }),
    ));

  it("one row's api error does not stop other rows", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ maxServers: 2 });
        yield* seedUsers("u1", "u2");
        yield* waiting("s1", "u1");
        yield* waiting("s2", "u2");
        yield* CloudScaler.tick(T0, T0);
        const [a, b] = yield* rows();
        expect(a).toBeDefined();
        expect(b).toBeDefined();
        sel.setStatus(a!.osServerId!, "ACTIVE");
        sel.setStatus(b!.osServerId!, "ACTIVE");
        // Привязка IP первого падает разовой ошибкой API — второй всё равно
        // доходит до `booting`, первый — в следующем тике.
        sel.fail(
          "associateFloatingIp",
          new SelectelError({ kind: "api", message: "HTTP 500", status: 500 }),
          1,
        );
        yield* CloudScaler.tick(at(T0, 10), T0);
        const states = (yield* rows()).map((r) => r.state).toSorted();
        expect(states).toEqual(["booting", "creating"]);
        yield* CloudScaler.tick(at(T0, 15), T0);
        expect((yield* rows()).every((r) => r.state === "booting")).toBe(true);
      }),
    ));

  it("failed server that still has a session is deleted only after it frees up", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup({ minServers: 1 });
        yield* seedUsers("u1");
        const ready = yield* readyServer(hub, sel, T0);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: ready.workerId!,
          slot: 0,
        });
        yield* db
          .update(cloudServers)
          .set({ state: "failed", error: "тест" })
          .where(eq(cloudServers.id, ready.id));

        yield* CloudScaler.tick(at(T0, 30), T0);
        expect(sel.callsOf("deleteServer")).toHaveLength(0);
        expect(sel.state.servers.has(ready.osServerId!)).toBe(true);

        yield* db
          .update(sessions)
          .set({ state: "ended", slotReleasedAt: at(T0, 32) })
          .where(eq(sessions.id, "s1"));
        yield* CloudScaler.tick(at(T0, 35), T0);
        expect((yield* rows()).find((r) => r.id === ready.id)!.state).toBe(
          "deleted",
        );
      }),
    ));

  it("auth error mid-tick is reported in status and leaves rows as they are", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        sel.setStatus(created.osServerId!, "ACTIVE");
        sel.fail(
          "getServer",
          new SelectelError({
            kind: "auth",
            message: "Selectel: не авторизован",
            status: 401,
          }),
        );

        yield* CloudScaler.tick(at(T0, 10), T0);

        expect((yield* onlyRow()).state).toBe("creating");
        const status = yield* loadCloudStatus;
        expect(status.error).toContain("не авторизован");
        expect(status.checkedAt).toBe(at(T0, 10).toISOString());
        expect(sel.callsOf("createServer")).toHaveLength(1);
      }),
    ));

  it("ACTIVE step fails: associateFloatingIp error leaves row creating until timeout", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ activeTimeoutMinutes: 3 });
        yield* seedUsers("u1");
        yield* requestServer("sel-timeout-test");
        yield* CloudScaler.tick(T0, T0);

        const created = yield* onlyRow();
        expect(created.state).toBe("creating");
        sel.setStatus(created.osServerId!, "ACTIVE");
        sel.fail(
          "associateFloatingIp",
          new SelectelError({
            kind: "quota",
            message: "Selectel: квота",
            status: 429,
          }),
          Infinity, // fail forever
        );

        // Before 3-min timeout: row stays creating, no deleteServer calls
        yield* CloudScaler.tick(at(T0, 60), T0);
        expect((yield* onlyRow()).state).toBe("creating");
        expect(sel.callsOf("deleteServer")).toHaveLength(0);

        // After timeout (now 181s > 180s): row becomes failed and starts deletion
        yield* CloudScaler.tick(at(T0, 181), T0);
        const failed = yield* onlyRow();
        expect(failed.state).toBe("failed");
        const paused = yield* loadCloudStatus;
        expect(paused.createFailures).toBe(1);
        expect(paused.pausedUntil).toBe(at(T0, 181 + 30).toISOString());
        expect(paused.errorKind).toBe("quota");

        // Next tick completes deletion: deleteServer, then volumes, FIP, retireWorker
        yield* CloudScaler.tick(at(T0, 185), T0);
        expect((yield* onlyRow()).state).toBe("deleted");
        expect(sel.callsOf("deleteServer")).toHaveLength(1);
        expect(sel.state.servers.has(created.osServerId!)).toBe(false);
        expect(sel.state.volumes.size).toBe(0);
        expect(sel.state.fips.size).toBe(0);
        expect(
          (yield* credentialsOf(created.workerId!)).revokedAt,
        ).not.toBeNull();
      }),
    ));

  it("missing config does not block drain of idle ready servers", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        // First setup with complete config to create the ready server
        const settings = yield* setup();
        yield* seedUsers("u1");
        const ready = yield* readyServer(hub, sel, T0); // created at T0, outside delete window

        // Now change the config to be incomplete (missing imageId)
        yield* saveCloudSettings({ ...settings, imageId: "" });

        // Add a pending requested row (which cannot be created due to missing imageId)
        const [pending] = yield* db
          .insert(cloudServers)
          .values({
            name: "sel-pending",
            state: "requested" as const,
            imageId: "img-1",
            flavorId: "3101",
          })
          .returning({ id: cloudServers.id });

        // Inside delete window, planScale should drain the idle ready server
        // even though there's a pending requested row that cannot be created
        yield* CloudScaler.tick(W, T0); // W is 10:52 UTC, inside the delete window (10:50..10:58, W);

        const all = yield* rows();
        const readyRow = all.find((r) => r.id === ready.id);
        expect(readyRow?.state).toBe("draining");
        expect(readyRow?.drainingAt?.toISOString()).toBe(W.toISOString());

        const reqRow = all.find((r) => r.id === pending?.id);
        expect(reqRow?.state).toBe("requested");

        const cloudStatus = yield* loadCloudStatus;
        expect(cloudStatus.error).toContain("образ диска"); // missing image error
      }),
    ));

  it("slow server becomes ACTIVE after timeout but step succeeds → booting not failed", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ activeTimeoutMinutes: 3 });
        yield* seedUsers("u1");
        yield* requestServer("sel-slow-boot");
        yield* CloudScaler.tick(T0, T0);

        const created = yield* onlyRow();
        expect(created.state).toBe("creating");

        // Server doesn't reach ACTIVE during first 3 min; just stays in BUILD
        yield* CloudScaler.tick(at(T0, 60), T0);
        expect((yield* onlyRow()).state).toBe("creating");

        // After 3 min 10 s (timeout is 3 min), server becomes ACTIVE
        // But associateFloatingIp succeeds, so row should go to booting, not failed
        sel.setStatus(created.osServerId!, "ACTIVE");
        yield* CloudScaler.tick(at(T0, 190), T0);

        const booting = yield* onlyRow();
        expect(booting.state).toBe("booting"); // Not failed!
        expect(booting.activeAt?.toISOString()).toBe(at(T0, 190).toISOString());
      }),
    ));

  it("after timeout, fatal Selectel error (auth) is not swallowed but ends tick", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ activeTimeoutMinutes: 1 });
        yield* seedUsers("u1");
        yield* requestServer("sel-auth-fail");
        yield* CloudScaler.tick(T0, T0);

        const created = yield* onlyRow();
        // Server reaches ACTIVE after timeout has expired (70s > 60s)
        sel.setStatus(created.osServerId!, "ACTIVE");
        // But associateFloatingIp fails with auth error (fatal)
        sel.fail(
          "associateFloatingIp",
          new SelectelError({
            kind: "auth",
            message: "Selectel: не авторизован",
            status: 401,
          }),
        );

        // Tick after timeout: ACTIVE is seen, associateFloatingIp fails with auth
        // Fatal error should not be swallowed by failRow, should end tick via contained
        yield* CloudScaler.tick(at(T0, 70), T0);

        // Row should still be in creating (not failed)
        expect((yield* onlyRow()).state).toBe("creating");

        // status.error should be set by contained (fatal error caught there)
        const status = yield* loadCloudStatus;
        expect(status.error).toContain("не авторизован");
      }),
    ));

  it("disabled cloud without servers does not call Selectel", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ enabled: false });
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        yield* CloudScaler.tick(T0, T0);
        expect(sel.state.calls).toHaveLength(0);
        expect(yield* rows()).toHaveLength(0);
      }),
    ));

  // Фоновый цикл вызывает сверку раз в RECONCILE_EVERY тиков через
  // `reconcileIfNeeded` — она не должна ходить в Selectel, когда облаку нечего
  // сверять, иначе установка без Selectel писала бы предупреждение каждую минуту.
  // Условие сверки — заданы ли учётные данные, а не включено ли облако
  // (сирот надо найти и у выключенного облака).
  it("reconcileIfNeeded skips Selectel when credentials are not configured", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        sel.state.configured = false;
        yield* setup();
        yield* CloudScaler.reconcileIfNeeded(T0, TAG);

        expect(sel.state.calls).toHaveLength(0);
      }),
    ));

  it("reconcileIfNeeded runs for a disabled cloud with configured credentials", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        // Настроек нет совсем — облако выключено, строк `cloud_servers` нет.
        yield* CloudScaler.reconcileIfNeeded(T0, TAG);

        expect(sel.callsOf("listServers")).toHaveLength(1);
      }),
    ));

  it("reconcileIfNeeded still runs while a row is pending even if cloud is disabled", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        // Облако выключили, но строка `deleting` ещё доводится до конца —
        // сверка должна её видеть, а не молчать до следующего включения.
        yield* db.insert(cloudServers).values({
          name: "sel-pending",
          state: "deleting",
          imageId: "img-1",
          flavorId: "3101",
          osServerId: "srv-does-not-exist",
          createdAt: at(T0, -60),
          deletingAt: at(T0, -5),
        });

        yield* CloudScaler.reconcileIfNeeded(T0, TAG);

        expect(sel.callsOf("listServers")).toHaveLength(1);
      }),
    ));

  // K = 3 проваленных сервера за N = 60 мин — пауза до часа от третьего с конца,
  // даже если нарастающая пауза кончилась.
  it("three failed servers within an hour pause creation until the hour passes", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup();
        yield* seedUsers("u1");
        for (const [i, minutesAgo] of [50, 40, 30].entries()) {
          yield* db
            .insert(workers)
            .values({ id: `sel-old-${i}`, publicIp: "", slots: 0 });
          yield* db.insert(cloudServers).values({
            name: `sel-old-${i}`,
            state: "deleted",
            imageId: "img-1",
            flavorId: "3101",
            workerId: `sel-old-${i}`,
            error: "агент не подключился за 10 мин после ACTIVE",
            createdAt: at(T0, -minutesAgo * 60),
            deletedAt: at(T0, -minutesAgo * 60 + 700),
          });
        }
        yield* waiting("s1", "u1");

        yield* CloudScaler.tick(T0, T0);

        expect(sel.callsOf("createServer")).toHaveLength(0);
        const status = yield* loadCloudStatus;
        expect(status.pausedUntil).toBe(at(T0, 10 * 60).toISOString());
        expect(status.error).toContain("3");

        // Час от третьего с конца прошёл — снова создаём.
        yield* CloudScaler.tick(at(T0, 10 * 60 + 5), T0);
        expect(sel.callsOf("createServer")).toHaveLength(1);
      }),
    ));

  it("servers Selectel had no capacity for do not pause creation for an hour", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup();
        yield* seedUsers("u1");
        // Ответ на заказ и `fault` сервера в ERROR — оба вида отказа «нет мощностей».
        const errors = [
          "No valid host was found. There are not enough hosts available.",
          "Selectel: ошибка создания сервера — No valid host was found. ",
          "Selectel: ошибка создания сервера — no valid host was found",
        ];
        for (const [i, error] of errors.entries()) {
          yield* db
            .insert(workers)
            .values({ id: `sel-old-${i}`, publicIp: "", slots: 0 });
          yield* db.insert(cloudServers).values({
            name: `sel-old-${i}`,
            state: "deleted",
            imageId: "img-1",
            flavorId: "3101",
            workerId: `sel-old-${i}`,
            error,
            createdAt: at(T0, -(30 - i * 5) * 60),
          });
        }
        yield* waiting("s1", "u1");

        yield* CloudScaler.tick(T0, T0);

        expect(sel.callsOf("createServer")).toHaveLength(1);
        expect((yield* loadCloudStatus).pausedUntil).toBeNull();
      }),
    ));

  it("failed rows older than an hour or without a server do not pause creation", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup();
        yield* seedUsers("u1");
        // Две свежие ошибки, третья — больше часа назад, и отказ «уже
        // максимум» (сервер не заказывался) не считаются за три.
        const failedRows = [
          { minutesAgo: 70, workerId: "sel-old-0" as string | null },
          { minutesAgo: 40, workerId: "sel-old-1" },
          { minutesAgo: 30, workerId: "sel-old-2" },
          { minutesAgo: 20, workerId: null },
        ];
        for (const [i, row] of failedRows.entries()) {
          if (row.workerId !== null)
            yield* db
              .insert(workers)
              .values({ id: row.workerId, publicIp: "", slots: 0 });
          yield* db.insert(cloudServers).values({
            name: `sel-old-${i}`,
            state: "deleted",
            imageId: "img-1",
            flavorId: "3101",
            workerId: row.workerId,
            error: "сбой",
            createdAt: at(T0, -row.minutesAgo * 60),
          });
        }
        yield* waiting("s1", "u1");

        yield* CloudScaler.tick(T0, T0);

        expect(sel.callsOf("createServer")).toHaveLength(1);
      }),
    ));

  // Готовый сервер без агента — не место.
  it("ready server whose agent is gone is not counted as a free slot", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup({ maxServers: 2 });
        yield* seedUsers("u1");
        const ready = yield* readyServer(hub, sel, T0);
        hub.infos.delete(ready.workerId!);
        yield* waiting("s1", "u1");

        yield* CloudScaler.tick(at(T0, 30), T0);

        expect(sel.callsOf("createServer")).toHaveLength(2);
        expect((yield* rows()).find((r) => r.id === ready.id)!.state).toBe(
          "ready",
        );
      }),
    ));

  it("ready server whose agent is gone longer than the enroll timeout fails with backoff", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        hub.infos.delete(ready.workerId!);

        // Готов с T0+20; 10 мин без агента ещё не прошло.
        yield* CloudScaler.tick(at(T0, 20 + 590), T0);
        expect((yield* onlyRow()).state).toBe("ready");

        yield* CloudScaler.tick(at(T0, 20 + 605), T0);
        const failed = yield* onlyRow();
        expect(failed.state).toBe("failed");
        expect(failed.error).toContain("агент");
        expect((yield* workerRow(ready.workerId!)).draining).toBe(true);
        const status = yield* loadCloudStatus;
        expect(status.createFailures).toBe(1);
        expect(status.pausedUntil).toBe(at(T0, 20 + 605 + 30).toISOString());
      }),
    ));

  it("ready server with a recently seen agent is kept while it reconnects", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        hub.infos.delete(ready.workerId!);
        // Агент был на связи 5 мин назад (рестарт агента, обрыв сети).
        yield* db
          .update(workers)
          .set({ lastSeenAt: at(T0, 20 + 605 - 300) })
          .where(eq(workers.id, ready.workerId!));

        yield* CloudScaler.tick(at(T0, 20 + 605), T0);
        expect((yield* onlyRow()).state).toBe("ready");
      }),
    ));

  // После рестарта оркестратора старые метки агента не причина упасть готовому
  // серверу раньше enrollTimeout с момента перезагрузки (пол для отсчёта — время
  // запуска слоя).
  it("ready server with old metrics after orchestrator restart is not failed until enrollTimeout from start", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        hub.infos.delete(ready.workerId!);
        // Последний контакт — 30 мин назад (давно, из прошлой жизни оркестратора).
        yield* db
          .update(workers)
          .set({ lastSeenAt: at(T0, 20 - 1800), statsAt: at(T0, 20 - 1800) })
          .where(eq(workers.id, ready.workerId!));

        // Оркестратор перезагрузился (startedAt = T0+15 min). Проверка в T0+16 min:
        // только 1 мин прошло с запуска — enrollTimeout ещё не истёк, сервер живой.
        const restart = at(T0, 900);
        yield* CloudScaler.tick(at(restart, 60), restart);
        expect((yield* onlyRow()).state).toBe("ready");

        // Проверка в T0+15 min + 10.5 min = T0+25.5 min: enrollTimeout(10 min) прошёл с момента
        // запуска — сервер теперь failed.
        yield* CloudScaler.tick(at(restart, 630), restart);
        const failed = yield* onlyRow();
        expect(failed.state).toBe("failed");
      }),
    ));

  // Создание по спросу — по общему правилу `cloudCanCreate`, в том числе
  // «учётные данные заданы».
  it("tick does not create servers when Selectel credentials are not configured", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        sel.state.configured = false;
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");

        yield* CloudScaler.tick(T0, T0);

        expect(sel.callsOf("createServer")).toHaveLength(0);
        expect(yield* rows()).toHaveLength(0);
      }),
    ));

  // Спрос — только сессии, которые облачный класс может запустить.
  it("waiting demand skips games the cloud server hardware does not fit", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const settings = yield* setup({ maxServers: 2 });
        yield* seedUsers("u1", "u2");
        yield* db.insert(games).values([
          { appId: 730, name: "Тяжёлая" },
          { appId: 440, name: "Лёгкая" },
        ]);
        yield* db.insert(gameRequirements).values([
          {
            appId: 730,
            minVramBytes: 40 * GiB,
            minRamBytes: 0,
            minCpuThreads: 0,
          },
          {
            appId: 440,
            minVramBytes: 8 * GiB,
            minRamBytes: 0,
            minCpuThreads: 0,
          },
        ]);
        yield* waiting("s1", "u1", 730);

        // Готового облачного сервера нет — железо неизвестно, сессия в счёт.
        expect(yield* CloudScaler.waitingDemand(T0, settings.classId)).toBe(1);

        const ready = yield* readyServer(hub, sel, at(T0, -60));
        yield* db
          .update(workers)
          .set({ hardware: hardware24GiB })
          .where(eq(workers.id, ready.workerId!));
        // 40 ГиБ VRAM облачному серверу (24 ГиБ) не по силам.
        expect(yield* CloudScaler.waitingDemand(T0, settings.classId)).toBe(0);

        yield* waiting("s2", "u2", 440);
        expect(yield* CloudScaler.waitingDemand(T0, settings.classId)).toBe(1);
      }),
    ));

  it("requested row with a delete request is closed without creating a server", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setup();
        const requested = yield* requestServer("sel-0d0e0f");
        yield* db
          .update(cloudServers)
          .set({ deleteRequestedAt: at(T0, -1) })
          .where(eq(cloudServers.id, requested.id));

        yield* CloudScaler.tick(T0, T0);

        const row = yield* onlyRow();
        expect(row.state).toBe("deleted");
        expect(row.deletedAt?.toISOString()).toBe(T0.toISOString());
        expect(sel.callsOf("createFloatingIp")).toHaveLength(0);
        expect(sel.callsOf("createServer")).toHaveLength(0);
      }),
    ));

  it("draining server goes back to work when a player is waiting", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        const ready = yield* readyServer(hub, sel, T0);

        yield* CloudScaler.tick(W, W);
        expect((yield* onlyRow()).state).toBe("draining");

        // Пока сервер «на обслуживании», в очередь встал игрок.
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: 570,
          createdAt: at(W, -10),
          stateSince: at(W, -10),
        });

        yield* CloudScaler.tick(at(W, 5), W);
        const kept = yield* onlyRow();
        expect(kept.state).toBe("ready");
        expect(kept.drainingAt).toBeNull();
        expect((yield* workerRow(ready.workerId!)).draining).toBe(false);
        expect(sel.callsOf("deleteServer")).toHaveLength(0);
      }),
    ));

  // Одна и та же ошибка Selectel — одно предупреждение, а не каждые 5 с.
  it("repeated Selectel error is logged once until it changes", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const warnings: Array<string> = [];
        const capture = Logger.make(({ logLevel, message }) => {
          const first = Array.isArray(message) ? message[0] : message;
          if (
            logLevel === "Warn" &&
            first === "Cloud tick stopped: Selectel unavailable"
          )
            warnings.push(first);
        });
        const authError = new SelectelError({
          kind: "auth",
          message: "Selectel: не авторизован",
          status: 401,
        });
        sel.fail("tokenExpiresAt", authError);
        const ticks = Effect.gen(function* () {
          yield* CloudScaler.tick(T0, T0);
          yield* CloudScaler.tick(at(T0, 5), T0);
          yield* CloudScaler.tick(at(T0, 10), T0);
          expect(warnings).toHaveLength(1);
          sel.fail(
            "tokenExpiresAt",
            new SelectelError({
              kind: "auth",
              message: "Selectel: токен отозван",
              status: 401,
            }),
          );
          yield* CloudScaler.tick(at(T0, 15), T0);
          yield* CloudScaler.tick(at(T0, 20), T0);
          expect(warnings).toHaveLength(2);
        });
        yield* ticks.pipe(
          Effect.provide(Logger.layer([capture])),
          Effect.provideService(References.MinimumLogLevel, "Warn"),
        );
        const status = yield* loadCloudStatus;
        expect(status.error).toContain("токен отозван");
        expect(status.errorKind).toBe("auth");
      }),
    ));

  // Досылка логов агента и консоль — перед первым шагом удаления.
  it("idle server delete waits for the agent's log flush, then deletes", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        sel.setConsole(ready.osServerId!, "10:00:00 booted\n");
        // `readyServer` уже провела сервер через booting → ready: там тоже
        // читается консоль (CloudScaler.advance) — отдельно от того, что
        // проверяет этот тест (чтение перед удалением).
        const afterBoot = sel.callsOf("consoleOutput").length;

        yield* CloudScaler.tick(W, W);
        expect((yield* onlyRow()).state).toBe("draining");

        hub.state.flush = "wait";
        yield* CloudScaler.tick(at(W, 5), W);
        // Строка уже встала на удаление (на то, ждём ли досылку логов, это
        // не влияет — ждёт только сам следующий шаг удаления).
        expect((yield* onlyRow()).state).toBe("deleting");
        expect(sel.callsOf("deleteServer")).toHaveLength(0);
        expect(sel.callsOf("consoleOutput")).toHaveLength(afterBoot);

        hub.state.flush = "go";
        yield* CloudScaler.tick(at(W, 10), W);
        expect(sel.callsOf("consoleOutput")).toHaveLength(afterBoot + 1);
        expect(sel.callsOf("deleteServer")).toEqual([[ready.osServerId]]);
        expect((yield* onlyRow()).state).toBe("deleted");

        const db = yield* Db;
        const logRows = yield* db
          .select()
          .from(logs)
          .where(eq(logs.cloudServer, ready.name));
        expect(logRows.map((r) => r.message)).toContain("booted");
      }),
    ));

  // После "go" повторный тик не должен запрашивать флаш ещё раз — иначе на мёртвом
  // соединении (Nova убила сервер без FIN, хаб ещё не заметил) второй запрос снова
  // получит "wait" и ждёт до LOG_FLUSH_TIMEOUT. Как и соседний тест на консоль —
  // c общим `memo`, который в проде живёт на весь процесс оркестратора.
  it("log flush is requested only once per row even while Nova is still deleting", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        sel.state.deleteDelayed = true;
        const memo = new Set<string>();

        yield* CloudScaler.tick(W, W, memo);
        expect((yield* onlyRow()).state).toBe("draining");

        // Первый шаг удаления: флаш запрошен (ответ "go"), deleteServer
        // отправлен, но getServer ещё находит сервер — teardown ждёт
        // следующего тика.
        yield* CloudScaler.tick(at(W, 5), W, memo);
        expect(hub.state.flushCalls).toEqual([ready.workerId!]);
        expect((yield* onlyRow()).state).toBe("deleting");

        // Свежий запрос вернул бы "wait" и ждал бы 30 с, но строка уже
        // помечена "flushed" в общем `memo` — повторного запроса нет.
        hub.state.flush = "wait";
        yield* CloudScaler.tick(at(W, 10), W, memo);
        expect(hub.state.flushCalls).toEqual([ready.workerId!]);
        expect((yield* onlyRow()).state).toBe("deleting");

        sel.state.deleteDelayed = false;
        yield* CloudScaler.tick(at(W, 15), W, memo);
        expect(hub.state.flushCalls).toEqual([ready.workerId!]);
        expect((yield* onlyRow()).state).toBe("deleted");
      }),
    ));

  it("server that never connected gets boot lines before delete", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        sel.setStatus(created.osServerId!, "ACTIVE");
        yield* CloudScaler.tick(at(T0, 30), T0);
        expect((yield* onlyRow()).state).toBe("booting");
        sel.setConsole(created.osServerId!, "00:00:05 cloud-init starting\n");

        // Агент не подключился дольше enrollTimeoutMinutes (10 мин) от ACTIVE.
        yield* CloudScaler.tick(at(T0, 30 + 601), T0);
        expect((yield* rows()).find((r) => r.id === created.id)!.state).toBe(
          "failed",
        );

        yield* CloudScaler.tick(at(T0, 30 + 605), T0);
        expect(sel.callsOf("consoleOutput")).toEqual([[created.osServerId]]);
        expect(sel.callsOf("deleteServer")).toEqual([[created.osServerId]]);
        expect((yield* rows()).find((r) => r.id === created.id)!.state).toBe(
          "deleted",
        );

        const db = yield* Db;
        const logRows = yield* db
          .select()
          .from(logs)
          .where(eq(logs.cloudServer, created.name));
        expect(logRows.map((r) => r.message)).toContain("cloud-init starting");
      }),
    ));

  it("console is read once per row even while Nova is still deleting", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        sel.setConsole(ready.osServerId!, "10:00:00 ok\n");
        const afterBoot = sel.callsOf("consoleOutput").length;
        sel.state.deleteDelayed = true;
        const memo = new Set<string>();

        yield* CloudScaler.tick(W, W, memo);
        expect((yield* onlyRow()).state).toBe("draining");

        yield* CloudScaler.tick(at(W, 5), W, memo);
        expect((yield* onlyRow()).state).toBe("deleting");
        expect(sel.callsOf("consoleOutput")).toHaveLength(afterBoot + 1);

        yield* CloudScaler.tick(at(W, 10), W, memo);
        expect(sel.callsOf("consoleOutput")).toHaveLength(afterBoot + 1);

        sel.state.deleteDelayed = false;
        yield* CloudScaler.tick(at(W, 15), W, memo);
        expect((yield* onlyRow()).state).toBe("deleted");
        expect(sel.callsOf("consoleOutput")).toHaveLength(afterBoot + 1);
      }),
    ));

  it("booting → ready captures console and logs Cloud server ready", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* seedUsers("u1");
        yield* waiting("s1", "u1");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        sel.setStatus(created.osServerId!, "ACTIVE");
        yield* CloudScaler.tick(at(T0, 30), T0);
        sel.setConsole(created.osServerId!, "00:00:10 steam client built\n");
        yield* agentConnects(hub, created.workerId!);

        const logged: Array<ReadonlyArray<unknown>> = [];
        const capture = Logger.make(({ message }) => {
          logged.push(Array.isArray(message) ? message : [message]);
        });
        yield* CloudScaler.tick(at(T0, 60), T0).pipe(
          Effect.provide(Logger.layer([capture])),
          Effect.provideService(References.MinimumLogLevel, "Info"),
        );

        expect((yield* onlyRow()).state).toBe("ready");
        expect(sel.callsOf("consoleOutput")).toEqual([[created.osServerId]]);

        const db = yield* Db;
        const logRows = yield* db
          .select()
          .from(logs)
          .where(eq(logs.cloudServer, created.name));
        expect(logRows.map((r) => r.message)).toContain("steam client built");

        const readyLog = logged.find((m) => m[0] === "Cloud server ready");
        expect(readyLog?.[1]).toMatchObject({
          name: created.name,
          workerId: created.workerId,
        });
        expect(
          typeof (readyLog?.[1] as { bootSeconds: number }).bootSeconds,
        ).toBe("number");
      }),
    ));

  it("no decision log on idle ticks", () =>
    runCloud((_hub, _sel) =>
      Effect.gen(function* () {
        yield* setup();
        const logged: Array<ReadonlyArray<unknown>> = [];
        const capture = Logger.make(({ message }) => {
          logged.push(Array.isArray(message) ? message : [message]);
        });
        yield* Effect.gen(function* () {
          for (let i = 0; i < 5; i++)
            yield* CloudScaler.tick(at(T0, i * 5), T0);
        }).pipe(
          Effect.provide(Logger.layer([capture])),
          Effect.provideService(References.MinimumLogLevel, "Info"),
        );
        const decisions = logged.filter((m) => m[0] === "Cloud scale decision");
        expect(decisions).toHaveLength(0);
      }),
    ));

  // То же самое решение скейлера не пишется в лог на каждом тике (цикл раз в 5 с
  // иначе писал бы тысячи одинаковых строк, пока создание заблокировано — здесь
  // шлюзом «Selectel не настроен»), но пишется снова, когда решение меняется
  // (вырос спрос).
  // Общий `memo` между тиками: в проде он живёт на весь фоновый фибер.
  it("logs the scale decision once, then again only once it changes (M4)", () =>
    runCloud((_hub, sel) =>
      Effect.gen(function* () {
        sel.state.configured = false;
        yield* setup();
        yield* seedUsers("u1", "u2");
        yield* waiting("s1", "u1");

        const logged: Array<ReadonlyArray<unknown>> = [];
        const capture = Logger.make(({ message }) => {
          logged.push(Array.isArray(message) ? message : [message]);
        });
        const memo = new Set<string>();

        yield* Effect.gen(function* () {
          yield* CloudScaler.tick(T0, T0, memo);
          yield* CloudScaler.tick(at(T0, 5), T0, memo);
          yield* CloudScaler.tick(at(T0, 10), T0, memo);
        }).pipe(
          Effect.provide(Logger.layer([capture])),
          Effect.provideService(References.MinimumLogLevel, "Info"),
        );
        expect(
          logged.filter((m) => m[0] === "Cloud scale decision"),
        ).toHaveLength(1);
        // Ничего не создалось — шлюз держит decision.create > 0 без эффекта,
        // так что строки выше действительно одинаковы, не только по счёту.
        expect(sel.callsOf("createServer")).toHaveLength(0);

        // Спрос выше (второй игрок в очереди) — решение изменилось, новая строка.
        yield* waiting("s2", "u2");
        yield* CloudScaler.tick(at(T0, 15), T0, memo).pipe(
          Effect.provide(Logger.layer([capture])),
          Effect.provideService(References.MinimumLogLevel, "Info"),
        );
        expect(
          logged.filter((m) => m[0] === "Cloud scale decision"),
        ).toHaveLength(2);
      }),
    ));

  // Строки `cg-net …` уходят в консоль уже после того, как сервер стал `ready`
  // и агент подключился — переход booting → ready их не захватывает. Переход сам ставит
  // `consoleReadAt`/`consoleDoneAt` по тому же чтению, что уже было
  // (`CloudScaler.advance`, booting case).
  it("booting → ready transition sets consoleReadAt, and consoleDoneAt when the marker is already there", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        yield* requestServer("sel-readyflag");
        yield* CloudScaler.tick(T0, T0);
        const created = yield* onlyRow();
        sel.setStatus(created.osServerId!, "ACTIVE");
        yield* CloudScaler.tick(at(T0, 10), T0);
        yield* agentConnects(hub, created.workerId!);
        sel.setConsole(
          created.osServerId!,
          "10:00:05 cg-net host ok\n10:00:06 cg-net done\n",
        );

        yield* CloudScaler.tick(at(T0, 20), T0);

        const ready = yield* onlyRow();
        expect(ready.state).toBe("ready");
        expect(ready.consoleReadAt?.toISOString()).toBe(
          at(T0, 20).toISOString(),
        );
        expect(ready.consoleDoneAt?.toISOString()).toBe(
          at(T0, 20).toISOString(),
        );
      }),
    ));

  it("booting → ready transition sets consoleReadAt but leaves consoleDoneAt null without the marker", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        expect(ready.consoleReadAt?.toISOString()).toBe(
          at(T0, 20).toISOString(),
        );
        expect(ready.consoleDoneAt).toBeNull();
      }),
    ));

  // Консоль облачного сервера читается не чаще раза в 30 с и не дольше 10
  // мин после `ready`, до строки `cg-net done`.
  it("tails the console after ready at most every 30 s, stops once the marker is read", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        sel.setConsole(ready.osServerId!, "10:00:00 cg-net host ok\n");
        const baseline = sel.callsOf("consoleOutput").length;
        yield* setConsoleFields(ready.id, {
          readyAt: T0,
          consoleReadAt: null,
          consoleDoneAt: null,
        });

        // readyAt только что — одно чтение, consoleReadAt = now.
        const now1 = at(T0, 60);
        yield* CloudScaler.tick(now1, T0);
        let row = yield* onlyRow();
        expect(row.state).toBe("ready");
        expect(sel.callsOf("consoleOutput")).toHaveLength(baseline + 1);
        expect(row.consoleReadAt?.toISOString()).toBe(now1.toISOString());
        expect(row.consoleDoneAt).toBeNull();

        // Через 10 с от последнего чтения — чтения нет.
        const now2 = at(now1, 10);
        yield* CloudScaler.tick(now2, T0);
        row = yield* onlyRow();
        expect(sel.callsOf("consoleOutput")).toHaveLength(baseline + 1);
        expect(row.consoleReadAt?.toISOString()).toBe(now1.toISOString());

        // Через 30 с от последнего чтения — снова читает.
        const now3 = at(now1, 30);
        yield* CloudScaler.tick(now3, T0);
        row = yield* onlyRow();
        expect(sel.callsOf("consoleOutput")).toHaveLength(baseline + 2);
        expect(row.consoleReadAt?.toISOString()).toBe(now3.toISOString());
        expect(row.consoleDoneAt).toBeNull();

        // Консоль с маркером — consoleDoneAt ставится, дальше чтений нет.
        sel.setConsole(
          ready.osServerId!,
          "10:00:00 cg-net host ok\n10:00:01 cg-net done\n",
        );
        const now4 = at(now3, 30);
        yield* CloudScaler.tick(now4, T0);
        row = yield* onlyRow();
        expect(sel.callsOf("consoleOutput")).toHaveLength(baseline + 3);
        expect(row.consoleDoneAt?.toISOString()).toBe(now4.toISOString());

        const now5 = at(now4, 30);
        yield* CloudScaler.tick(now5, T0);
        expect(sel.callsOf("consoleOutput")).toHaveLength(baseline + 3);
        row = yield* onlyRow();
        expect(row.consoleReadAt?.toISOString()).toBe(now4.toISOString());
      }),
    ));

  // Без маркера больше 10 мин после `ready` дочитывать бесполезно — install.sh
  // давно закончился, а сервер не удалять (сессии могут идти), поэтому тихо
  // прекращаем читать.
  it("stops tailing the console once 10 minutes have passed since ready without a marker", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        sel.setConsole(ready.osServerId!, "10:00:00 booting\n");
        const baseline = sel.callsOf("consoleOutput").length;
        yield* setConsoleFields(ready.id, {
          readyAt: T0,
          consoleReadAt: null,
          consoleDoneAt: null,
        });

        yield* CloudScaler.tick(at(T0, 10 * 60 + 1), T0);

        expect(sel.callsOf("consoleOutput")).toHaveLength(baseline);
        const row = yield* onlyRow();
        expect(row.consoleReadAt).toBeNull();
        expect(row.consoleDoneAt).toBeNull();
      }),
    ));

  it("does not tail the console when the row has no osServerId", () =>
    runCloud((hub, sel) =>
      Effect.gen(function* () {
        yield* setup();
        const ready = yield* readyServer(hub, sel, T0);
        const baseline = sel.callsOf("consoleOutput").length;
        const db = yield* Db;
        yield* db
          .update(cloudServers)
          .set({ osServerId: null })
          .where(eq(cloudServers.id, ready.id));
        yield* setConsoleFields(ready.id, {
          readyAt: T0,
          consoleReadAt: null,
          consoleDoneAt: null,
        });

        yield* CloudScaler.tick(at(T0, 60), T0);

        expect(sel.callsOf("consoleOutput")).toHaveLength(baseline);
        const row = yield* onlyRow();
        expect(row.consoleReadAt).toBeNull();
      }),
    ));
});
