// Сессия EGS-игры: `sessionSpec`, `gameCommands` и жизненный цикл сессии (старт, этапы,
// выход игры) на фейковом dockerd. По образцу `supervisor/ownGame.test.ts`, но с
// `command.egs` вместо `command.ownGame`: код обмена кладётся
// `putArchive` под holdVolumes до `docker.start`, Steam не трогается (ни вход, ни параметры
// запуска, ни выгрузка облака), игру заканчивает `cg-egs-close`/обёртка
// `cg-game-exit`, а не `pkill` по `AppId=`.
import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCommand, AgentReport, ProfileCommit } from "@cg/rpc";
import { HOME_GATE_FILE } from "../src/supervisor/constants";
import {
  Context,
  type Duration,
  Effect,
  Layer,
  Logger,
  Queue,
  Redacted,
  References,
} from "effect";
import { TestClock } from "effect/testing";
import { AgentConfig, type AgentConfigValues } from "../src/config";
import {
  type ContainerInfo,
  type ContainerSpec,
  DockerClient,
  DockerError,
  type DockerClientShape,
} from "../src/DockerClient";
import { PACK_OUTPUT } from "../src/profile/HomeProfile";
import { ProfileCommitter } from "../src/profile/ProfileCommitter";
import { ProfileStore } from "../src/profile/ProfileStore";
import {
  commands,
  failReasons,
  gameCommands,
  SessionSupervisor,
  sessionSpec,
  type SessionSupervisorShape,
} from "../src/SessionSupervisor";
import { FreeSpace } from "../src/DiskSpace";
import { PrefixTemplates } from "../src/PrefixTemplate";
import { defaultHostProbe, HostProbe } from "../src/WorkerMonitor";
import { tarOfFile, testConfig, testSteamLogin, unusedDocker } from "./fakes";

const bytes = (text: string) => new TextEncoder().encode(text);

const decoder = new TextDecoder();

/** Октальное ASCII-поле ustar (с замыкающим `\0`) → число. */
const readOctal = (tar: Uint8Array, offset: number, length: number) =>
  Number.parseInt(
    decoder
      .decode(tar.subarray(offset, offset + length))
      .replace(/\0/g, "")
      .trim(),
    8,
  );

/**
 * Разбирает единственную запись ustar-архива, который кладёт `putExchangeCode`
 * (`singleFileTar`): имя, права, владелец и содержимое — чтобы проверить, что
 * внутрь контейнера уходит именно код обмена, а не что-то ещё.
 */
const tarEntry = (tar: Uint8Array) => {
  const size = readOctal(tar, 124, 12);
  return {
    name: decoder.decode(tar.subarray(0, 100)).replace(/\0.*$/s, ""),
    mode: readOctal(tar, 100, 8),
    uid: readOctal(tar, 108, 8),
    gid: readOctal(tar, 116, 8),
    data: tar.subarray(512, 512 + size),
  };
};

/** Искусственный appId EGS-игры (диапазон `EGS_APP_ID_MIN`–`EGS_APP_ID_MAX` из @cg/rpc). */
const EGS_APP_ID = 1_800_000_777;

/** Запуск EGS-игры (`StartSession.egs`): аккаунт Epic и одноразовый код обмена. */
const egsLaunch = {
  appName: "epic-mock-game",
  exchangeCode: Redacted.make("super-secret-exchange-code"),
  accountId: "epic-acc-1",
  displayName: "EpicPlayer",
};

const start: Extract<AgentCommand, { _tag: "StartSession" }> = {
  _tag: "StartSession",
  sessionId: "s1",
  userId: "u1",
  appId: EGS_APP_ID,
  slot: 1,
  udpPort: 59001,
  profile: null,
  steamLogin: null,
};

const egsStart: Extract<AgentCommand, { _tag: "StartSession" }> = {
  ...start,
  egs: egsLaunch,
};

const streamUrl = "http://cg-session-s1:8080";

describe("sessionSpec for egs", () => {
  it("sessionSpec for egs sets CG_GAME, app, account, legendary tmpfs and label", () => {
    const config = testConfig({});
    const spec = sessionSpec(config, egsStart, "pw");
    expect(spec.env.CG_GAME).toBe("/usr/local/bin/cg-egs-launch");
    expect(spec.env.CG_EGS_APP).toBe("epic-mock-game");
    expect(spec.env.CG_EGS_ACCOUNT_ID).toBe("epic-acc-1");
    expect(spec.labels["cg.egs"]).toBe("epic-mock-game");
    expect(spec.labels["cg.app"]).toBe(String(EGS_APP_ID));
    expect(spec.tmpfs).toEqual({
      "/dev/input": "mode=1777,size=64k,nosuid,nodev,noexec",
      "/run/cg-legendary": "mode=0700,uid=1000,size=64m",
    });
    // Слои Steam (клиент/библиотека) — как у любой сессии: EGS-игра видна
    // через те же overlay-тома steamapps, код обмена сюда не попадает.
    expect(spec.mounts.map((mount) => mount.volume)).toEqual([
      "cg-s-s1-client",
      "cg-s-s1-apps",
    ]);
    // Доп. binds не нужны — в отличие от своей игры, нет read-only монтирования пакета.
    expect(spec.binds).toEqual([
      "/usr/lib/x86_64-linux-gnu/nvidia/current/libnvidia-allocator.so.550.163.01:/usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.1:ro",
      "/usr/lib/x86_64-linux-gnu/nvidia/current/libnvidia-allocator.so.550.163.01:/usr/lib/x86_64-linux-gnu/gbm/nvidia-drm_gbm.so:ro",
    ]);
  });

  it("Steam sessionSpec is unchanged", () => {
    const config = testConfig({});
    const spec = sessionSpec(config, start, "pw");
    // Полный снимок env/labels Steam-сессии: поддержка EGS не должна задевать
    // ни одного её поля.
    expect(spec.env).toEqual({
      CG_APP_ID: String(EGS_APP_ID),
      SELKIES_WEBRTC_UDP_MUX_PORT: "59001",
      SELKIES_WEBRTC_PUBLIC_IP: "203.0.113.7",
      PASSWD: "",
      SELKIES_BASIC_AUTH_PASSWORD: "pw",
      CG_HOME_GATE: "/var/lib/cg-home/ready",
      SELKIES_MANUAL_WIDTH: "1920",
      SELKIES_MANUAL_HEIGHT: "1080",
      DISPLAY_SIZEW: "1920",
      DXVK_FRAME_RATE: "120",
      VKD3D_FRAME_RATE: "120",
      DISPLAY_SIZEH: "1080",
      SELKIES_VIDEO_BITRATE: "10000,2000-40000",
    });
    expect(spec.labels).toEqual({
      "cg.session": "s1",
      "cg.slot": "1",
      "cg.app": String(EGS_APP_ID),
      "cg.user": "u1",
      "cg.base-version": "",
      "cg.home-gate": "1",
    });
    expect(spec.tmpfs).toEqual({
      "/dev/input": "mode=1777,size=64k,nosuid,nodev,noexec",
    });
  });
});

describe("gameCommands for egs", () => {
  it("gameCommands for egs use launcher pattern, cg-egs-close and --egs stage", () => {
    const target = {
      name: "cg-session-s1",
      appId: EGS_APP_ID,
      ownGame: undefined,
      egs: { appName: "epic-mock-game" },
    };
    const cmd = gameCommands(target);
    expect(cmd.game).toEqual([
      "pgrep",
      "-f",
      "cg-game-exit /usr/local/bin/cg-egs-launch( |$)",
    ]);
    expect(cmd.closeGame).toEqual(["/usr/local/bin/cg-egs-close"]);
    expect(cmd.stage).toEqual(["/usr/local/bin/cg-session-stage", "--egs"]);
    // Steam-игра (нет ownGame/egs) — команды по appId.
    const steamTarget = {
      name: "cg-session-s1",
      appId: 1794680,
      ownGame: undefined,
      egs: undefined,
    };
    expect(gameCommands(steamTarget).game).toEqual(commands.game(1794680));
  });
});

/** Подхваченный контейнер EGS-игры `a` с меткой `cg.egs`. */
const egsContainer: ContainerInfo = {
  name: "cg-session-a",
  labels: {
    "cg.session": "a",
    "cg.slot": "1",
    "cg.app": String(EGS_APP_ID),
    "cg.user": "ua",
    "cg.base-version": "3",
    "cg.egs": egsLaunch.appName,
  },
  running: true,
};

/** Фейковый dockerd, хранилище профилей и оркестратор для сессии EGS-игры. */
const makeFake = () => {
  const scratch = mkdtempSync(join(tmpdir(), "cg-egs-session-"));
  const state = {
    scratch,
    calls: [] as string[],
    created: [] as ContainerSpec[],
    selkies: true,
    /** Процесс игры (обёртка `cg-game-exit`) жив. */
    game: false,
    gameExit: undefined as string | undefined,
    pkillKills: true,
    existing: [] as ContainerInfo[],
    helpers: [] as ContainerInfo[],
    volumes: [] as string[],
    put: [] as Array<{ container: string; path: string; tar: Uint8Array }>,
    /** `putArchive` (код обмена) отвечает ошибкой — проверка failure-пути. */
    putArchiveFails: false,
    packed: bytes("session-home-tar"),
    packExit: 0,
    uploaded: [] as Array<{ userId: string; tar: Uint8Array }>,
    commits: [] as ProfileCommit[],
    logged: [] as Array<string>,
    dockerCalls: 0,
    stages: [] as Array<string | { exitCode: number }>,
    lastStage: "computer" as string | { exitCode: number },
    cloudChecks: 0,
    metrics: {
      memoryBytes: 512 * 2 ** 20,
      cpuStep: 0,
      systemStep: 120_000_000_000,
      onlineCpus: 12,
      topPids: [] as number[],
      smi: "NVIDIA GeForce GTX 1650 SUPER, 4096, 300, 0, 0, 40, 550.163.01\n" as
        string | undefined,
      gpuProcesses:
        '<nvidia_smi_log><gpu id="0"><processes></processes></gpu></nvidia_smi_log>' as
          string | undefined,
    },
  };
  const record = (call: string) => {
    state.dockerCalls++;
    state.calls.push(call);
  };
  const docker: DockerClientShape = {
    ...unusedDocker,
    create: (spec) =>
      Effect.sync(() => {
        record(`create ${spec.name}`);
        state.created.push(spec);
        return `id-${spec.name}`;
      }),
    start: (name) => Effect.sync(() => record(`start ${name}`)),
    stop: (name, timeoutSec) =>
      Effect.sync(() => record(`stop ${name} ${timeoutSec}`)),
    remove: (name) => Effect.sync(() => record(`remove ${name}`)),
    wait: (name) =>
      Effect.sync(() => {
        record(`wait ${name}`);
        return 0;
      }),
    // Строка о сбое захвата GPU entrypoint'а сюда не попадает — только проверка не падает.
    logs: () =>
      Effect.sync(() => {
        state.dockerCalls++;
        return "";
      }),
    inspect: (name) =>
      Effect.sync(() => {
        record(`inspect ${name}`);
        return state.existing.find((container) => container.name === name);
      }),
    listByLabel: (label) =>
      Effect.sync(() => {
        record(`list ${label}`);
        return label === "cg.helper" ? state.helpers : state.existing;
      }),
    createVolume: (volume) =>
      Effect.sync(() => record(`createVolume ${volume.name}`)),
    removeVolume: (name) => Effect.sync(() => record(`removeVolume ${name}`)),
    volumeExists: (name) =>
      Effect.sync(() => {
        record(`volumeExists ${name}`);
        return state.volumes.includes(name);
      }),
    listVolumes: (label) =>
      Effect.sync(() => {
        record(`listVolumes ${label}`);
        return [];
      }),
    putArchive: (container, path, tar) =>
      Effect.suspend(() => {
        record(`putArchive ${container} ${path}`);
        state.put.push({ container, path, tar });
        return state.putArchiveFails
          ? Effect.fail(
              new DockerError({
                operation: "putArchive",
                message: "disk full",
              }),
            )
          : Effect.void;
      }),
    getArchive: (container, path) =>
      Effect.suspend(() => {
        record(`getArchive ${container} ${path}`);
        if (path !== PACK_OUTPUT)
          return Effect.fail(
            new DockerError({
              operation: "getArchive",
              status: 404,
              message: "no such file",
            }),
          );
        return Effect.succeed(tarOfFile("cg-profile.tar", state.packed));
      }),
    archiveSize: (container, path) =>
      Effect.suspend(() => {
        record(`archiveSize ${container} ${path}`);
        if (path !== PACK_OUTPUT)
          return Effect.fail(
            new DockerError({
              operation: "archiveSize",
              status: 404,
              message: "no such file",
            }),
          );
        return Effect.succeed(state.packed.length);
      }),
    stats: () =>
      Effect.sync(() => {
        const m = state.metrics;
        return {
          memoryBytes: m.memoryBytes,
          cpuNanos: m.cpuStep,
          systemNanos: m.systemStep,
          onlineCpus: m.onlineCpus,
        };
      }),
    top: () => Effect.sync(() => state.metrics.topPids),
    exec: (name, cmd) =>
      Effect.suspend(() => {
        state.dockerCalls++;
        if (cmd[0] === "/usr/local/bin/cg-session-stage") {
          // Опрос этапов частый — не копим в общем журнале вызовов.
        } else if (
          cmd[0] === "pkill" ||
          cmd[0]?.startsWith("/usr/local/bin/cg-")
        )
          state.calls.push(`exec ${name} ${cmd.join(" ")}`);
        switch (cmd[0]) {
          case "curl":
            if (cmd.at(-1) !== "http://localhost:8080/api/status")
              return Effect.succeed({ exitCode: 2, stdout: "" });
            return Effect.succeed({
              exitCode: state.selkies ? 0 : 7,
              stdout: "",
            });
          case "pgrep":
            if (
              cmd.join(" ") !==
              "pgrep -f cg-game-exit /usr/local/bin/cg-egs-launch( |$)"
            )
              return Effect.succeed({ exitCode: 2, stdout: "" });
            return Effect.succeed({
              exitCode: state.game ? 0 : 1,
              stdout: state.game ? "42\n" : "",
            });
          // EGS-сессия никогда не выгружает облако Steam, но счётчик настоящий:
          // регрессия, которая дёрнет grep, будет видна в `cloudChecks`.
          case "grep":
            state.cloudChecks++;
            return Effect.succeed({ exitCode: 1, stdout: "0\n" });
          // Метки образа в этом фейке не читаются — агент открывает ворота дома вслепую.
          case "sh":
            return Effect.succeed({
              exitCode: cmd.join(" ").includes(HOME_GATE_FILE) ? 0 : 2,
              stdout: "",
            });
          case "cat":
            if (cmd.join(" ") !== "cat /tmp/cg-game-exit")
              return Effect.succeed({ exitCode: 2, stdout: "" });
            return Effect.succeed(
              state.gameExit === undefined
                ? { exitCode: 1, stdout: "" }
                : { exitCode: 0, stdout: state.gameExit },
            );
          case "/usr/local/bin/cg-egs-close":
            if (state.pkillKills) state.game = false;
            return Effect.succeed({ exitCode: 0, stdout: "" });
          case "/usr/local/bin/cg-session-stage": {
            if (cmd.join(" ") !== "/usr/local/bin/cg-session-stage --egs")
              return Effect.succeed({ exitCode: 2, stdout: "" });
            const answer = state.stages.shift() ?? state.lastStage;
            state.lastStage = answer;
            return Effect.succeed(
              typeof answer === "string"
                ? { exitCode: 0, stdout: `${answer}\n` }
                : { exitCode: answer.exitCode, stdout: "" },
            );
          }
          case "/usr/local/bin/cg-profile-pack":
            return Effect.succeed({ exitCode: state.packExit, stdout: "" });
          // Steam не трогаем у EGS-игры: вход/параметры запуска/выгрузка облака
          // не должны вызываться вовсе (тест «exchange code never appears in
          // agent logs» и «egs game exit» проверяют их отсутствие в calls).
          default:
            return Effect.succeed({ exitCode: 127, stdout: "" });
        }
      }),
  };
  const store = ProfileStore.of({
    get: () => Effect.die(new Error("not used in these tests")),
    put: (userId, tar) =>
      Effect.sync(() => {
        state.calls.push(`store.put ${userId}`);
        state.uploaded.push({ userId, tar });
        return {
          objectKey: `profiles/${userId}/new.cgp`,
          sizeBytes: tar.length + 32,
        };
      }),
    remove: () => Effect.void,
    forget: () => Effect.void,
  });
  const committer = ProfileCommitter.of({
    commit: (payload) =>
      Effect.sync(() => {
        state.calls.push(`commit ${payload.objectKey}`);
        state.commits.push(payload);
        return true;
      }),
    attach: () => Effect.void,
  });
  return { state, docker, store, committer };
};

type Fake = ReturnType<typeof makeFake>;

interface Harness {
  readonly fake: Fake;
  readonly supervisor: SessionSupervisorShape;
  readonly drain: Effect.Effect<Array<AgentReport>>;
  readonly drainAll: Effect.Effect<Array<AgentReport>>;
  readonly tick: (duration: Duration.Input) => Effect.Effect<void>;
}

/** Супервизор на фейках и TestClock; `logs`, если дан, собирает текст всех записей лога. */
const run = (
  body: (h: Harness) => Effect.Effect<void, unknown>,
  setup: (fake: Fake) => void = () => {},
  options: {
    readonly logs?: Array<string>;
    readonly config?: Partial<AgentConfigValues>;
  } = {},
) => {
  const fake = makeFake();
  setup(fake);
  const program = Effect.gen(function* () {
    const context = yield* Layer.build(
      SessionSupervisor.layer.pipe(
        Layer.provide(Layer.succeed(DockerClient, fake.docker)),
        Layer.provide(Layer.succeed(ProfileStore, fake.store)),
        Layer.provide(Layer.succeed(ProfileCommitter, fake.committer)),
        Layer.provide(
          Layer.succeed(
            AgentConfig,
            testConfig({ scratchDir: fake.state.scratch, ...options.config }),
          ),
        ),
      ),
    );
    const supervisor = Context.get(context, SessionSupervisor);
    const drainAll = Queue.clear(supervisor.reports);
    const drain = drainAll.pipe(
      Effect.map((reports) =>
        reports.filter(
          (report) =>
            report._tag !== "SessionStage" && report._tag !== "SessionMetrics",
        ),
      ),
    );
    const tick = (duration: Duration.Input) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(duration);
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
      });
    yield* tick("0 seconds");
    yield* body({ fake, supervisor, drain, drainAll, tick });
  });
  const logs = options.logs;
  return Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(HostProbe, {
        ...defaultHostProbe,
        nvidiaSmi: Effect.sync(() => fake.state.metrics.smi),
        nvidiaSmiProcesses: Effect.sync(() => fake.state.metrics.gpuProcesses),
      }),
      Effect.provideService(FreeSpace, () =>
        Effect.succeed(1024 * 1024 * 1024 * 1024),
      ),
      Effect.provideService(PrefixTemplates, {
        ensure: () => Effect.succeed("skipped" as const),
        building: () => false,
      }),
      (effect) =>
        logs === undefined
          ? Effect.provide(
              effect,
              Logger.layer([
                Logger.make(({ logLevel, message }) => {
                  fake.state.logged.push(JSON.stringify([logLevel, message]));
                }),
              ]),
            ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn"))
          : effect.pipe(
              Effect.provide(
                Logger.layer([
                  Logger.make(({ message }) => {
                    logs.push(JSON.stringify(message));
                  }),
                ]),
              ),
              Effect.provideService(References.MinimumLogLevel, "All"),
            ),
      Effect.ensuring(
        Effect.sync(() =>
          rmSync(fake.state.scratch, { recursive: true, force: true }),
        ),
      ),
    ),
  );
};

/**
 * `run`, но с настоящим каталогом EGS-игры на диске — с ним `start()` проходит
 * проверку `egsGameDir`. `withGame: false` —
 * каталог не создаётся, для проверки обратного случая.
 */
const runEgs = async (
  body: (h: Harness) => Effect.Effect<void, unknown>,
  setup: (fake: Fake) => void = () => {},
  options: {
    readonly logs?: Array<string>;
    readonly withGame?: boolean;
  } = {},
) => {
  const libraryDir = mkdtempSync(join(tmpdir(), "cg-egs-library-"));
  try {
    if (options.withGame !== false)
      mkdirSync(join(libraryDir, "steamapps", "egs", egsLaunch.appName), {
        recursive: true,
      });
    await run(body, setup, {
      ...(options.logs !== undefined && { logs: options.logs }),
      config: { libraryDir },
    });
  } finally {
    rmSync(libraryDir, { recursive: true, force: true });
  }
};

/** Вызовы после первого `from` (включительно). */
const callsFrom = (fake: Fake, from: string) =>
  fake.state.calls.slice(fake.state.calls.indexOf(from));

/** Помощник, который держит тома слоёв `id` смонтированными до старта контейнера. */
const held = (id: string) => [
  `remove cg-s-${id}-hold`,
  `create cg-s-${id}-hold`,
  `start cg-s-${id}-hold`,
];

/** Остановка контейнера сессии `id` с сохранённым профилем: удалить его и слои. */
const removedWithLayers = (id: string) => [
  `stop cg-session-${id} 15`,
  `remove cg-session-${id}`,
  `removeVolume cg-s-${id}-client`,
  `removeVolume cg-s-${id}-apps`,
  `remove cg-s-${id}-cleanup`,
  `create cg-s-${id}-cleanup`,
  `start cg-s-${id}-cleanup`,
  `wait cg-s-${id}-cleanup`,
  `remove cg-s-${id}-cleanup`,
];

describe("EGS session lifecycle", () => {
  it("start puts exchange code while layers are held, before docker start, and never seeds Steam login", () =>
    runEgs((h) =>
      Effect.gen(function* () {
        // Как у настоящей Steam-сессии: steamLogin и его сброс заданы, но для
        // EGS-игры посев и сброс должны быть пропущены целиком.
        yield* h.supervisor.handle({
          ...egsStart,
          steamLogin: testSteamLogin(),
          steamLoginResetAt: "2026-11-03T10:00:00.000Z",
        });
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl,
            protected: false,
            sharedKeyboard: false,
          },
        ]);
        expect(callsFrom(h.fake, "create cg-session-s1")).toEqual([
          "create cg-session-s1",
          "inspect cg-session-s1",
          // Код обмена — только пока тома держит помощник: putArchive в
          // незапущенный контейнер сам монтирует volatile-слои, а после
          // размонтирования ядро не даёт смонтировать их снова (EINVAL).
          ...held("s1"),
          "putArchive cg-session-s1 /var/lib/cg-egs",
          "start cg-session-s1",
          "remove cg-s-s1-hold",
        ]);
        // Код обмена кладётся файлом в контейнер — не сеется ни в Steam, ни иначе.
        expect(h.fake.state.put).toHaveLength(1);
        const put = h.fake.state.put[0];
        expect(put?.container).toBe("cg-session-s1");
        expect(put?.path).toBe("/var/lib/cg-egs");
        const entry = tarEntry(put!.tar);
        expect(entry.name).toBe("exchange-code");
        expect(decoder.decode(entry.data)).toBe(
          Redacted.value(egsLaunch.exchangeCode),
        );
        expect(entry.mode).toBe(0o400);
        expect(entry.uid).toBe(1000);
        expect(entry.gid).toBe(1000);
      }),
    ));

  it("exchange code never appears in agent logs", () => {
    const logs: Array<string> = [];
    return runEgs(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(egsStart);
          yield* h.tick("0 seconds");
          yield* h.drain;
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          yield* h.drain;
          h.fake.state.game = false;
          h.fake.state.gameExit = "code 0\n";
          yield* h.tick("5 seconds");
          yield* h.drain;
          yield* h.tick("10 seconds");
          const raw = Redacted.value(egsLaunch.exchangeCode);
          expect(logs.some((line) => line.includes(raw))).toBe(false);
        }),
      undefined,
      { logs },
    );
  });

  it("exchange code is absent from spec and logs when putArchive fails", () => {
    const logs: Array<string> = [];
    return runEgs(
      (h) =>
        Effect.gen(function* () {
          h.fake.state.putArchiveFails = true;
          yield* h.supervisor.handle(egsStart);
          yield* h.tick("0 seconds");
          const reports = yield* h.drainAll;
          expect(
            reports.some(
              (report) =>
                report._tag === "Failed" &&
                report.reason === failReasons.dockerStart,
            ),
          ).toBe(true);
          const raw = Redacted.value(egsLaunch.exchangeCode);
          expect(logs.some((line) => line.includes(raw))).toBe(false);
          // Контейнер успел быть создан (putArchive идёт после create) — код
          // обмена не должен всплыть ни в его env, ни в его метках.
          const spec = h.fake.state.created.find(
            (created) => created.name === "cg-session-s1",
          );
          expect(spec).toBeDefined();
          expect(JSON.stringify(spec?.env ?? {})).not.toContain(raw);
          expect(JSON.stringify(spec?.labels ?? {})).not.toContain(raw);
        }),
      undefined,
      { logs },
    );
  });

  it("egs game exit ends session without Steam shutdown", () =>
    runEgs((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle(egsStart);
        yield* h.tick("0 seconds");
        yield* h.drain;
        // pgrep обёртки: 0, 0, 1.
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        h.fake.state.gameExit = "code 0\n";
        yield* h.tick("5 seconds");
        // Облака у EGS-игры нет: Stopped сразу после выхода игры.
        expect(yield* h.drain).toEqual([
          { _tag: "GameState", sessionId: "s1", running: true },
          { _tag: "GameState", sessionId: "s1", running: false, end: "quit" },
          {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: false,
            profileSaved: true,
          },
        ]);
        expect(h.fake.state.cloudChecks).toBe(0);
        expect(h.fake.state.calls).not.toContain(
          "exec cg-session-s1 /usr/local/bin/cg-steam-shutdown",
        );
      }),
    ));

  it("cg-egs-launch exit 3 (Epic login failed) reports endReason epicLogin", () =>
    runEgs((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle(egsStart);
        yield* h.tick("0 seconds");
        yield* h.drain;
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        // Лаунчер не вошёл в Epic кодом обмена — выход 3 (контракт cg-egs-launch).
        h.fake.state.gameExit = "code 3\n";
        yield* h.tick("5 seconds");
        const reports = yield* h.drain;
        expect(reports).toContainEqual({
          _tag: "GameState",
          sessionId: "s1",
          running: false,
          end: "error",
          endReason: "epicLogin",
        });
      }),
    ));

  it("other non-zero exit of an EGS game has no endReason", () =>
    runEgs((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle(egsStart);
        yield* h.tick("0 seconds");
        yield* h.drain;
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        h.fake.state.gameExit = "code 1\n";
        yield* h.tick("5 seconds");
        const reports = yield* h.drain;
        expect(reports).toContainEqual({
          _tag: "GameState",
          sessionId: "s1",
          running: false,
          end: "error",
        });
      }),
    ));

  it("EGS game without an installed copy fails with ownGameMissing, no docker calls", () =>
    runEgs(
      (h) =>
        Effect.gen(function* () {
          const before = h.fake.state.dockerCalls;
          yield* h.supervisor.handle(egsStart);
          yield* h.tick("0 seconds");
          expect(yield* h.drainAll).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.ownGameMissing,
            },
          ]);
          expect(h.fake.state.dockerCalls).toBe(before);
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      undefined,
      { withGame: false },
    ));

  it("EGS session on an image without EGS support (stage exit 2) fails with egsUnsupported", () =>
    runEgs(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(egsStart);
          yield* h.tick("0 seconds");
          // Старый образ: cg-session-stage не знает `--egs` и выходит с 2.
          const reports = yield* h.drainAll;
          expect(reports.at(-1)).toEqual({
            _tag: "Failed",
            sessionId: "s1",
            reason: failReasons.egsUnsupported,
          });
          expect(h.fake.state.calls).toContain("stop cg-session-s1 15");
          expect(
            h.fake.state.logged.filter((line) =>
              line.includes("no EGS support"),
            ),
          ).toHaveLength(1);
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => {
        fake.state.stages = [{ exitCode: 2 }];
      },
    ));

  it("adopts an EGS session after agent restart: EGS commands, no cloud baseline", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          expect(yield* h.supervisor.snapshot).toEqual([
            {
              sessionId: "a",
              slot: 1,
              streamUrl: "http://cg-session-a:8080",
              gameRunning: true,
            },
          ]);
          yield* h.drain;
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "a" });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "a",
              cloudSynced: false,
              profileSaved: true,
            },
          ]);
          // Команда закрытия — EGS (cg-egs-close), не pkill по AppId=/своей игре.
          expect(
            callsFrom(h.fake, "exec cg-session-a /usr/local/bin/cg-egs-close"),
          ).toEqual([
            "exec cg-session-a /usr/local/bin/cg-egs-close",
            "exec cg-session-a /usr/local/bin/cg-profile-pack --gzip",
            "archiveSize cg-session-a /tmp/cg-profile.tar",
            "getArchive cg-session-a /tmp/cg-profile.tar",
            "store.put ua",
            "commit profiles/ua/new.cgp",
            ...removedWithLayers("a"),
          ]);
          // Облака у EGS нет вовсе: подхват не считал базовый countCloudEvents, а
          // остановка не грепала журнал Steam.
          expect(h.fake.state.cloudChecks).toBe(0);
        }),
      (fake) => {
        mkdirSync(join(fake.state.scratch, "a", "client", "upper"), {
          recursive: true,
        });
        fake.state.game = true;
        fake.state.existing = [egsContainer];
      },
    ));
});
