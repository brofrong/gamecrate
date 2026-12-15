import { describe, expect, it } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentReport } from "@cg/rpc";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  References,
} from "effect";
import { TestClock } from "effect/testing";
import { AgentConfig, type AgentConfigValues } from "../src/config";
import {
  SHARED_MARKER,
  SHARED_PROBE_TIMEOUT,
  ShareCommand,
  type ShareCommandShape,
  ShareError,
} from "../src/SharedLibrary";
import {
  defaultHostProbe,
  HostProbe,
  type HostProbeShape,
  STATS_INTERVAL,
  WorkerMonitor,
  type WorkerMonitorShape,
} from "../src/WorkerMonitor";
import { testConfig } from "./fakes";
import { syncShare } from "./installer/harness";

const GiB = 2 ** 30;
const MiB = 2 ** 20;

/** `/proc/cpuinfo` brofrong: Ryzen 5 2600X, 6 ядер / 12 потоков. */
const cpuinfo = Array.from({ length: 12 }, (_, i) =>
  [
    `processor\t: ${i}`,
    "vendor_id\t: AuthenticAMD",
    "model name\t: AMD Ryzen 5 2600X Six-Core Processor",
    "cpu cores\t: 6",
    "",
  ].join("\n"),
).join("\n");

const meminfo = [
  "MemTotal:       32795732 kB",
  "MemFree:         2586332 kB",
  "MemAvailable:   20000000 kB",
  "Buffers:          512984 kB",
  "Cached:         20599344 kB",
  "SReclaimable:    1000000 kB",
  "",
].join("\n");

const smi = "NVIDIA GeForce GTX 1650 SUPER, 4096, 4, 7, 3, 40, 550.163.01\n";

/** Блочные устройства brofrong (+ loop0, который не показываем). */
const blockDevices: Record<
  string,
  { size: number; rotational: 0 | 1; level?: string; slaves?: string[] }
> = {
  loop0: { size: 1000000, rotational: 0 },
  md127: {
    size: 15625000000,
    rotational: 0,
    level: "raid5",
    slaves: ["sda", "sdb", "sdd"],
  },
  nvme0n1: { size: 488397168, rotational: 0 },
  sda: { size: 1953525168, rotational: 1 },
  sdb: { size: 1953525168, rotational: 1 },
  sdc: { size: 976773168, rotational: 0 },
  sdd: { size: 1953525168, rotational: 1 },
};

type FsInfo = {
  dev: number;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
};

/** Фейковый хост brofrong; поля можно поменять до старта монитора. */
const makeHost = () => {
  const host = {
    /** Снимки `/proc/stat` по порядку чтения (последний повторяется). */
    procStat: [
      "cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 1 2 3",
      "cpu  150 0 150 900 0 0 0 0 0 0\ncpu0 1 2 3",
      "cpu  250 0 250 900 0 0 0 0 0 0\ncpu0 1 2 3",
      "cpu  250 0 250 1100 0 0 0 0 0 0\ncpu0 1 2 3",
    ],
    statReads: 0,
    uptimeReads: 0,
    smi: smi as string | undefined,
    /** Сколько раз прочитан nvidia-smi (проверка, что snapshot зовёт его один раз). */
    smiReads: 0,
    fs: new Map<string, FsInfo>([
      [
        "/scratch",
        {
          dev: 2049,
          totalBytes: 400 * GiB,
          usedBytes: 100 * GiB,
          freeBytes: 280 * GiB,
        },
      ],
      [
        "/raid/cloud-gaming/steam-client",
        {
          dev: 2049,
          totalBytes: 400 * GiB,
          usedBytes: 100 * GiB,
          freeBytes: 280 * GiB,
        },
      ],
      [
        "/raid/cloud-gaming/library",
        {
          dev: 2431,
          totalBytes: 7000 * GiB,
          usedBytes: 1000 * GiB,
          freeBytes: 6000 * GiB,
        },
      ],
    ]),
    mtimes: new Map<string, Date>([
      ["/raid/cloud-gaming/steam-client", new Date("2026-10-27T23:11:00.000Z")],
    ]),
    /** Пути, на которых `fsInfo`/`mtime` висят (жёсткое монтирование NFS без сервера). */
    hang: new Set<string>(),
    /** Зависшие вызовы; вызов функции — NFS ответило, вызов вернул текущее значение. */
    parked: [] as Array<() => void>,
    /** Пути вызовов `fsInfo`/`mtime` по порядку. */
    probed: [] as Array<string>,
  };
  const sys = (path: string): string | undefined => {
    const match = /^\/sys\/block\/([^/]+)\/(.+)$/.exec(path);
    if (match === null) return undefined;
    const device = blockDevices[match[1]!];
    if (device === undefined) return undefined;
    switch (match[2]) {
      case "size":
        return `${device.size}\n`;
      case "queue/rotational":
        return `${device.rotational}\n`;
      case "md/level":
        return device.level === undefined ? undefined : `${device.level}\n`;
      default:
        return undefined;
    }
  };
  const probe: HostProbeShape = {
    readText: (path) =>
      Effect.sync(() => {
        switch (path) {
          case "/proc/cpuinfo":
            return cpuinfo;
          case "/proc/meminfo":
            return meminfo;
          case "/proc/stat":
            return host.procStat[
              Math.min(host.statReads++, host.procStat.length - 1)
            ];
          case "/proc/uptime":
            return `${1000 + 5 * ++host.uptimeReads}.37 20000.00\n`;
          default:
            return sys(path);
        }
      }),
    listDir: (path) =>
      Effect.sync(() => {
        if (path === "/sys/block") return Object.keys(blockDevices);
        const match = /^\/sys\/block\/([^/]+)\/md\/slaves$/.exec(path);
        return match === null ? [] : (blockDevices[match[1]!]?.slaves ?? []);
      }),
    fsInfo: (dir) =>
      Effect.suspend(() => {
        host.probed.push(dir);
        return host.hang.has(dir)
          ? Effect.callback<FsInfo | undefined>((resume) => {
              host.parked.push(() =>
                resume(Effect.sync(() => host.fs.get(dir))),
              );
            })
          : Effect.succeed(host.fs.get(dir));
      }),
    mtime: (path) =>
      Effect.suspend(() => {
        host.probed.push(path);
        return host.hang.has(path)
          ? Effect.callback<Date | undefined>((resume) => {
              host.parked.push(() =>
                resume(Effect.sync(() => host.mtimes.get(path))),
              );
            })
          : Effect.succeed(host.mtimes.get(path));
      }),
    nvidiaSmi: Effect.sync(() => {
      host.smiReads++;
      return host.smi;
    }),
    nvidiaSmiProcesses: Effect.sync(() => undefined),
  };
  return { host, probe };
};

type Host = ReturnType<typeof makeHost>["host"];

/** Монитор на фейковом хосте и TestClock. */
const run = (
  body: (h: {
    readonly host: Host;
    readonly monitor: WorkerMonitorShape;
    readonly tick: (duration: Duration.Input) => Effect.Effect<void>;
  }) => Effect.Effect<void, unknown>,
  setup: (host: Host) => void = () => {},
  config: Partial<AgentConfigValues> = {},
  share: ShareCommandShape = syncShare,
) => {
  const { host, probe } = makeHost();
  setup(host);
  return Effect.gen(function* () {
    const context = yield* Layer.build(
      WorkerMonitor.layer.pipe(
        Layer.provide(
          Layer.succeed(
            AgentConfig,
            testConfig({ agentCommit: "abc1234", ...config }),
          ),
        ),
      ),
    );
    const monitor = Context.get(context, WorkerMonitor);
    const tick = (duration: Duration.Input) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(duration);
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
      });
    yield* tick("0 seconds");
    yield* body({ host, monitor, tick });
  }).pipe(
    Effect.scoped,
    Effect.provide(TestClock.layer()),
    Effect.provideService(HostProbe, probe),
    Effect.provideService(ShareCommand, share),
    Effect.provideService(References.MinimumLogLevel, "None"),
    Effect.runPromise,
  );
};

const statsOf = (reports: ReadonlyArray<AgentReport>) =>
  reports.map((report) => {
    if (report._tag !== "WorkerStats")
      throw new Error(`unexpected report ${report._tag}`);
    return report.stats;
  });

describe("WorkerMonitor", () => {
  it("hardware: CPU, память, GPU и диски brofrong", () =>
    run(({ monitor }) =>
      Effect.gen(function* () {
        const { hardware } = yield* monitor.snapshot;
        if (hardware === undefined) throw new Error("hardware is undefined");
        expect(hardware.cpuModel).toBe("AMD Ryzen 5 2600X Six-Core Processor");
        expect(hardware.cpuCores).toBe(6);
        expect(hardware.cpuThreads).toBe(12);
        expect(hardware.memoryBytes).toBe(32795732 * 1024);
        expect(hardware.gpus).toEqual([
          { name: "NVIDIA GeForce GTX 1650 SUPER", memoryBytes: 4096 * MiB },
        ]);
        // loop0 — не физический диск.
        expect(hardware.disks.map((d) => d.name)).toEqual([
          "md127",
          "nvme0n1",
          "sda",
          "sdb",
          "sdc",
          "sdd",
        ]);
        const byName = new Map(hardware.disks.map((d) => [d.name, d]));
        expect(byName.get("nvme0n1")).toEqual({
          name: "nvme0n1",
          kind: "nvme",
          sizeBytes: 488397168 * 512,
          raidLevel: null,
          members: [],
        });
        expect(byName.get("md127")).toEqual({
          name: "md127",
          kind: "raid",
          sizeBytes: 15625000000 * 512,
          raidLevel: "raid5",
          members: ["sda", "sdb", "sdd"],
        });
        expect(byName.get("sda")).toEqual({
          name: "sda",
          kind: "hdd",
          sizeBytes: 1953525168 * 512,
          raidLevel: null,
          members: [],
        });
        expect(byName.get("sdc")?.kind).toBe("ssd");
      }),
    ));

  it("versions: коммит агента, образ сессии, драйвер, сборка клиента Steam, поддержка EGS", () =>
    run(({ monitor }) =>
      Effect.gen(function* () {
        expect((yield* monitor.snapshot).versions).toEqual({
          agentCommit: "abc1234",
          sessionImage: "cg-session:550.163.01",
          driver: "550.163.01",
          steamClientBuiltAt: "2026-10-27T23:11:00.000Z",
          agentVersion: "dev",
          egs: true,
        });
      }),
    ));

  it("каталог клиента Steam недоступен — steamClientBuiltAt null", () =>
    run(
      ({ monitor }) =>
        Effect.gen(function* () {
          expect(
            (yield* monitor.snapshot).versions?.steamClientBuiltAt,
          ).toBeNull();
        }),
      (host) => host.mtimes.clear(),
    ));

  it("nvidia-smi недоступен — нет GPU, драйвер null, в снимке gpus пуст", () =>
    run(
      ({ monitor, tick }) =>
        Effect.gen(function* () {
          const { hardware, versions } = yield* monitor.snapshot;
          expect(hardware?.gpus).toEqual([]);
          expect(versions?.driver).toBeNull();
          yield* tick(STATS_INTERVAL);
          const [stats] = statsOf(yield* Queue.clear(monitor.reports));
          expect(stats?.gpus).toEqual([]);
        }),
      (host) => {
        host.smi = undefined;
      },
    ));

  it("nvidia-smi зовётся один раз на snapshot (не по разу на hardware и versions)", () =>
    run(({ host, monitor }) =>
      Effect.gen(function* () {
        const before = host.smiReads;
        yield* monitor.snapshot;
        expect(host.smiReads - before).toBe(1);
      }),
    ));

  it("плейсхолдеры nvidia-smi (не [N/A]) — null на своём месте, снимок схемно валиден", () =>
    run(
      ({ monitor, tick }) =>
        Effect.gen(function* () {
          const { hardware } = yield* monitor.snapshot;
          // memoryTotalBytes null → в hardware.gpus.memoryBytes это 0 (не nullable там).
          expect(hardware?.gpus).toEqual([
            { name: "Tesla T4", memoryBytes: 0 },
          ]);
          yield* tick(STATS_INTERVAL);
          const [stats] = statsOf(yield* Queue.clear(monitor.reports));
          expect(stats?.gpus).toEqual([
            {
              utilPercent: 0,
              encoderPercent: 0,
              temperatureC: 40,
              memoryUsedBytes: null,
              memoryTotalBytes: null,
            },
          ]);
        }),
      (host) => {
        host.smi =
          "Tesla T4, [Not Supported], [Not Supported], 0, 0, 40, 550.1\n";
      },
    ));

  it("схемно невалидный снимок WorkerStats не кладётся в очередь", () =>
    run(
      ({ monitor, tick }) =>
        Effect.gen(function* () {
          yield* tick(STATS_INTERVAL);
          expect(yield* Queue.clear(monitor.reports)).toEqual([]);
        }),
      (host) => {
        // Отрицательный usedBytes ФС (statfs отдал что-то странное) — вне
        // хост-разборщиков агента, но WorkerStats.filesystems его не пропустит.
        host.fs.set("/scratch", {
          dev: 2049,
          totalBytes: 400 * GiB,
          usedBytes: -1,
          freeBytes: 280 * GiB,
        });
      },
    ));

  it("первый снимок — через STATS_INTERVAL, по двум замерам CPU", () =>
    run(({ monitor, tick }) =>
      Effect.gen(function* () {
        expect(yield* Queue.clear(monitor.reports)).toEqual([]);
        yield* tick(Duration.subtract(STATS_INTERVAL, Duration.millis(1)));
        expect(yield* Queue.clear(monitor.reports)).toEqual([]);
        yield* tick(Duration.millis(1));
        const all = statsOf(yield* Queue.clear(monitor.reports));
        expect(all).toHaveLength(1);
        expect(all[0]).toEqual({
          // cpu  100 0 100 800 → cpu  150 0 150 900: Δtotal 200, Δidle 100.
          cpuPercent: 50,
          memory: {
            totalBytes: 32795732 * 1024,
            usedBytes:
              (32795732 - 2586332 - (512984 + 20599344 + 1000000)) * 1024,
            cacheBytes: (512984 + 20599344 + 1000000) * 1024,
          },
          gpus: [
            {
              utilPercent: 7,
              encoderPercent: 3,
              temperatureC: 40,
              memoryUsedBytes: 4 * MiB,
              memoryTotalBytes: 4096 * MiB,
            },
          ],
          // scratch и клиент Steam на одной ФС, библиотека — на другой.
          filesystems: [
            {
              purposes: ["scratch", "steamClient"],
              totalBytes: 400 * GiB,
              usedBytes: 100 * GiB,
              freeBytes: 280 * GiB,
            },
            {
              purposes: ["library"],
              totalBytes: 7000 * GiB,
              usedBytes: 1000 * GiB,
              freeBytes: 6000 * GiB,
            },
          ],
          uptimeSeconds: 1005,
        });
      }),
    ));

  it("недоступный каталог пропускается в filesystems", () =>
    run(
      ({ monitor, tick }) =>
        Effect.gen(function* () {
          yield* tick(STATS_INTERVAL);
          const [stats] = statsOf(yield* Queue.clear(monitor.reports));
          expect(stats?.filesystems.map((fs) => fs.purposes)).toEqual([
            ["scratch"],
            ["library"],
          ]);
        }),
      (host) => {
        host.fs.delete("/raid/cloud-gaming/steam-client");
      },
    ));

  it("очередь отчётов скользящая: после трёх интервалов — только последний снимок", () =>
    run(({ monitor, tick }) =>
      Effect.gen(function* () {
        yield* tick(Duration.times(STATS_INTERVAL, 3));
        const all = statsOf(yield* Queue.clear(monitor.reports));
        expect(all).toHaveLength(1);
        // Третий замер: cpu  250 0 250 900 → cpu  250 0 250 1100 — простой.
        expect(all[0]?.cpuPercent).toBe(0);
        expect(all[0]?.uptimeSeconds).toBe(1015);
      }),
    ));
});

describe("WorkerMonitor library", () => {
  it("роль gamestore — в снимке список игр библиотеки", async () => {
    const library = await mkdtemp(join(tmpdir(), "cg-monitor-library-"));
    try {
      await mkdir(join(library, "steamapps"));
      await Bun.write(
        join(library, "steamapps", "appmanifest_2379780.acf"),
        '"AppState"\n{\n\t"appid"\t\t"2379780"\n\t"name"\t\t"Balatro"\n\t"SizeOnDisk"\t\t"67108864"\n}\n',
      );
      await run(
        ({ monitor, tick }) =>
          Effect.gen(function* () {
            yield* tick(STATS_INTERVAL);
            const [stats] = statsOf(yield* Queue.clear(monitor.reports));
            expect(stats?.library).toEqual([
              { appId: 2379780, name: "Balatro", sizeBytes: 67108864 },
            ]);
          }),
        () => {},
        { roles: ["gamestore"], libraryDir: library },
      );
    } finally {
      await rm(library, { recursive: true, force: true });
    }
  });

  it("без роли gamestore поля library нет", () =>
    run(({ monitor, tick }) =>
      Effect.gen(function* () {
        yield* tick(STATS_INTERVAL);
        const [stats] = statsOf(yield* Queue.clear(monitor.reports));
        expect(stats).toBeDefined();
        expect(stats !== undefined && "library" in stats).toBe(false);
      }),
    ));
});

describe("WorkerMonitor ownGames", () => {
  it("GAMES_DIR задан — в снимке список пакетов своих игр", async () => {
    const games = await mkdtemp(join(tmpdir(), "cg-monitor-games-"));
    try {
      await mkdir(join(games, "soh", "9.3.1-1"), { recursive: true });
      await Bun.write(join(games, "soh", "9.3.1-1", "run"), "#!/bin/sh\n");
      await chmod(join(games, "soh", "9.3.1-1", "run"), 0o755);
      await run(
        ({ monitor, tick }) =>
          Effect.gen(function* () {
            yield* tick(STATS_INTERVAL);
            const [stats] = statsOf(yield* Queue.clear(monitor.reports));
            expect(stats?.ownGames).toEqual([
              { slug: "soh", version: "9.3.1-1" },
            ]);
          }),
        () => {},
        { gamesDir: Option.some(games) },
      );
    } finally {
      await rm(games, { recursive: true, force: true });
    }
  });

  it("без GAMES_DIR поля ownGames нет", () =>
    run(({ monitor, tick }) =>
      Effect.gen(function* () {
        yield* tick(STATS_INTERVAL);
        const [stats] = statsOf(yield* Queue.clear(monitor.reports));
        expect(stats).toBeDefined();
        expect(stats !== undefined && "ownGames" in stats).toBe(false);
      }),
    ));
});

describe("WorkerMonitor ownGames из общей библиотеки", () => {
  const writePackage = async (root: string, slug: string, version: string) => {
    await mkdir(join(root, slug, version), { recursive: true });
    await Bun.write(join(root, slug, version, "run"), "#!/bin/sh\n");
    await chmod(join(root, slug, version, "run"), 0o755);
  };

  /** Временные `GAMES_DIR` и общая библиотека; `soh/9.3.1-1` — в локальном. */
  const withDirs = async (
    body: (games: string, shared: string) => Promise<void>,
  ) => {
    const dir = await mkdtemp(join(tmpdir(), "cg-monitor-own-"));
    try {
      const games = join(dir, "games");
      const shared = join(dir, "shared");
      await writePackage(games, "soh", "9.3.1-1");
      await mkdir(shared);
      await body(games, shared);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  /** Маркер и ФС общей библиотеки на фейковом хосте: хранилище смонтировано. */
  const mountShared = (shared: string) => (host: Host) => {
    host.fs.set(shared, {
      dev: 77,
      totalBytes: 1000 * GiB,
      usedBytes: 300 * GiB,
      freeBytes: 700 * GiB,
    });
    host.mtimes.set(join(shared, SHARED_MARKER), new Date(0));
  };

  const firstOwnGames = async (config: Partial<AgentConfigValues>) => {
    let ownGames: unknown = "no snapshot";
    await run(
      ({ monitor, tick }) =>
        Effect.gen(function* () {
          yield* tick(STATS_INTERVAL);
          const [stats] = statsOf(yield* Queue.clear(monitor.reports));
          ownGames = stats === undefined ? "no snapshot" : stats.ownGames;
        }),
      Option.match(config.sharedLibraryDir ?? Option.none(), {
        onNone: () => () => {},
        onSome: mountShared,
      }),
      config,
    );
    return ownGames;
  };

  it("пакеты общей библиотеки и GAMES_DIR — одним списком без повторов", () =>
    withDirs(async (games, shared) => {
      await writePackage(join(shared, "own-games"), "x", "1");
      await writePackage(join(shared, "own-games"), "soh", "9.3.1-1");
      expect(
        await firstOwnGames({
          gamesDir: Option.some(games),
          sharedLibraryDir: Option.some(shared),
        }),
      ).toEqual([
        { slug: "soh", version: "9.3.1-1" },
        { slug: "x", version: "1" },
      ]);
    }));

  // Раскладка собирает пакет в `.staging/<copyId>` и `.place-<copyId>`: недособранное
  // не должно попасть в список, иначе планировщик пошлёт сессию на пустой каталог.
  it("временные каталоги раскладки и пакеты без run не попадают в список", () =>
    withDirs(async (games, shared) => {
      const root = join(shared, "own-games");
      await writePackage(join(root, ".staging"), "c1", "run");
      await writePackage(root, ".place-c2", "1");
      await writePackage(root, "x", ".place-c3");
      await mkdir(join(root, "y", "2"), { recursive: true });
      await writePackage(root, "x", "1");
      expect(
        await firstOwnGames({
          gamesDir: Option.some(games),
          sharedLibraryDir: Option.some(shared),
        }),
      ).toEqual([
        { slug: "soh", version: "9.3.1-1" },
        { slug: "x", version: "1" },
      ]);
    }));

  it("без GAMES_DIR, но с общей библиотекой — поле есть, пакеты из неё", () =>
    withDirs(async (_games, shared) => {
      await writePackage(join(shared, "own-games"), "x", "1");
      expect(
        await firstOwnGames({ sharedLibraryDir: Option.some(shared) }),
      ).toEqual([{ slug: "x", version: "1" }]);
    }));

  it("не воркер — поля ownGames нет и с общей библиотекой", () =>
    withDirs(async (games, shared) => {
      await writePackage(join(shared, "own-games"), "x", "1");
      expect(
        await firstOwnGames({
          roles: ["gamestore"],
          gamesDir: Option.some(games),
          sharedLibraryDir: Option.some(shared),
        }),
      ).toBeUndefined();
    }));

  it("зависший список общей библиотеки: через 5 с только локальные, следующий снимок не ждёт", () =>
    withDirs(async (games, shared) => {
      const listed: Array<string> = [];
      const hung: ShareCommandShape = {
        ...syncShare,
        list: (path) =>
          Effect.suspend(() => {
            listed.push(path);
            return Effect.never;
          }),
      };
      await run(
        ({ monitor, tick }) =>
          Effect.gen(function* () {
            yield* tick(STATS_INTERVAL);
            expect(yield* Queue.clear(monitor.reports)).toEqual([]);
            yield* tick(SHARED_PROBE_TIMEOUT);
            const [first] = statsOf(yield* Queue.clear(monitor.reports));
            expect(first?.ownGames).toEqual([
              { slug: "soh", version: "9.3.1-1" },
            ]);
            yield* tick(STATS_INTERVAL);
            const [second] = statsOf(yield* Queue.clear(monitor.reports));
            expect(second?.ownGames).toEqual([
              { slug: "soh", version: "9.3.1-1" },
            ]);
            yield* tick(Duration.times(STATS_INTERVAL, 3));
            // Висит первый скан; следующие снимки не начинают свой.
            expect(listed).toEqual([join(shared, "own-games")]);
          }),
        mountShared(shared),
        {
          gamesDir: Option.some(games),
          sharedLibraryDir: Option.some(shared),
        },
        hung,
      );
    }));

  it("скан общей библиотеки, вернувшийся после таймаута, попадает в следующий снимок", () =>
    withDirs(async (games, shared) => {
      let release: (() => void) | undefined;
      const slow: ShareCommandShape = {
        ...syncShare,
        list: (path) =>
          path === join(shared, "own-games")
            ? Effect.callback<ReadonlyArray<string>>((resume) => {
                release = () => resume(Effect.succeed(["x"]));
              })
            : syncShare.list(path),
      };
      await writePackage(join(shared, "own-games"), "x", "1");
      await run(
        ({ monitor, tick }) =>
          Effect.gen(function* () {
            yield* tick(Duration.sum(STATS_INTERVAL, SHARED_PROBE_TIMEOUT));
            const [first] = statsOf(yield* Queue.clear(monitor.reports));
            expect(first?.ownGames).toEqual([
              { slug: "soh", version: "9.3.1-1" },
            ]);
            release?.();
            yield* tick(STATS_INTERVAL);
            const [second] = statsOf(yield* Queue.clear(monitor.reports));
            expect(second?.ownGames).toEqual([
              { slug: "soh", version: "9.3.1-1" },
              { slug: "x", version: "1" },
            ]);
          }),
        mountShared(shared),
        {
          gamesDir: Option.some(games),
          sharedLibraryDir: Option.some(shared),
        },
        slow,
      );
    }));

  // Настоящий `list` бросает зависший readdir по SHARED_PROBE_TIMEOUT, а вызов
  // остаётся висеть в ядре: новый скан на каждом снимке копил бы такие вызовы.
  it("зависшее NFS: скан не повторяется, пока маркер не ответит; после восстановления пакеты снова есть", () =>
    withDirs(async (games, shared) => {
      const root = join(shared, "own-games");
      const marker = join(shared, SHARED_MARKER);
      await writePackage(root, "x", "1");
      const nfs = { hung: false, host: undefined as Host | undefined };
      let rootLists = 0;
      const timedOut = (what: string) =>
        Effect.never.pipe(
          Effect.timeoutOrElse({
            duration: SHARED_PROBE_TIMEOUT,
            orElse: () =>
              Effect.fail(new ShareError({ message: `${what} timed out` })),
          }),
        );
      const realLike: ShareCommandShape = {
        ...syncShare,
        list: (path) =>
          Effect.suspend(() => {
            if (path === root) rootLists++;
            if (!nfs.hung) return syncShare.list(path);
            // Хранилище отвалилось сразу после удачной проверки маркера.
            nfs.host?.hang.add(marker);
            return timedOut(`readdir ${path}`);
          }),
        exists: (path) =>
          Effect.suspend(() =>
            nfs.hung ? timedOut(`stat ${path}`) : syncShare.exists(path),
          ),
      };
      const both = [
        { slug: "soh", version: "9.3.1-1" },
        { slug: "x", version: "1" },
      ];
      await run(
        ({ host, monitor, tick }) =>
          Effect.gen(function* () {
            const latestOwnGames = Effect.gen(function* () {
              const all = statsOf(yield* Queue.clear(monitor.reports));
              return all[all.length - 1]?.ownGames;
            });
            yield* tick(STATS_INTERVAL);
            expect(yield* latestOwnGames).toEqual(both);

            nfs.hung = true;
            const before = rootLists;
            for (let i = 0; i < 12; i++) yield* tick(STATS_INTERVAL);
            expect(yield* latestOwnGames).toEqual([
              { slug: "soh", version: "9.3.1-1" },
            ]);
            expect(rootLists - before).toBeLessThanOrEqual(1);

            nfs.hung = false;
            host.hang.delete(marker);
            for (const wake of host.parked.splice(0)) wake();
            for (let i = 0; i < 3; i++) yield* tick(STATS_INTERVAL);
            expect(yield* latestOwnGames).toEqual(both);
          }),
        (host) => {
          mountShared(shared)(host);
          nfs.host = host;
        },
        {
          gamesDir: Option.some(games),
          sharedLibraryDir: Option.some(shared),
        },
        realLike,
      );
    }));

  // Без маркера на месте хранилища — пустой локальный каталог или не то хранилище.
  it("общая библиотека без маркера — только локальные пакеты, скан не запускается", () =>
    withDirs(async (games, shared) => {
      await writePackage(join(shared, "own-games"), "x", "1");
      const listed: Array<string> = [];
      const counting: ShareCommandShape = {
        ...syncShare,
        list: (path) =>
          Effect.suspend(() => {
            listed.push(path);
            return syncShare.list(path);
          }),
      };
      await run(
        ({ monitor, tick }) =>
          Effect.gen(function* () {
            for (let i = 0; i < 3; i++) yield* tick(STATS_INTERVAL);
            const all = statsOf(yield* Queue.clear(monitor.reports));
            expect(all[all.length - 1]?.ownGames).toEqual([
              { slug: "soh", version: "9.3.1-1" },
            ]);
            expect(listed).toEqual([]);
          }),
        () => {},
        {
          gamesDir: Option.some(games),
          sharedLibraryDir: Option.some(shared),
        },
        counting,
      );
    }));
});

describe("WorkerMonitor sharedLibrary", () => {
  const dir = "/srv/cg/shared-library";
  const marker = `${dir}/${SHARED_MARKER}`;
  const mount = (host: Host) => {
    host.fs.set(dir, {
      dev: 77,
      totalBytes: 1000 * GiB,
      usedBytes: 300 * GiB,
      freeBytes: 700 * GiB,
    });
    host.mtimes.set(marker, new Date(0));
  };

  it("stats include shared library filesystem", () =>
    run(
      ({ monitor, tick }) =>
        Effect.gen(function* () {
          yield* tick(STATS_INTERVAL);
          const [stats] = statsOf(yield* Queue.clear(monitor.reports));
          expect(stats?.filesystems).toContainEqual({
            purposes: ["sharedLibrary"],
            totalBytes: 1000 * GiB,
            usedBytes: 300 * GiB,
            freeBytes: 700 * GiB,
          });
        }),
      mount,
      { sharedLibraryDir: Option.some(dir) },
    ));

  // Старый оркестратор не знает `sharedLibrary` и отверг бы весь снимок.
  it("без SHARED_LIBRARY_DIR каталог не проверяется и в снимке его нет", () =>
    run(
      ({ host, monitor, tick }) =>
        Effect.gen(function* () {
          yield* tick(STATS_INTERVAL);
          const [stats] = statsOf(yield* Queue.clear(monitor.reports));
          expect(stats?.filesystems.flatMap((fs) => fs.purposes)).not.toContain(
            "sharedLibrary",
          );
          expect(host.probed).not.toContain(marker);
        }),
      mount,
    ));

  // Без маркера на месте хранилища — локальный диск: его место за общее не выдаём.
  it("без маркера ФС общей библиотеки в снимок не попадает", () =>
    run(
      ({ host, monitor, tick }) =>
        Effect.gen(function* () {
          yield* tick(STATS_INTERVAL);
          const [stats] = statsOf(yield* Queue.clear(monitor.reports));
          expect(stats?.filesystems.flatMap((fs) => fs.purposes)).not.toContain(
            "sharedLibrary",
          );
          expect(host.probed).not.toContain(dir);
        }),
      (host) => {
        mount(host);
        host.mtimes.delete(marker);
      },
      { sharedLibraryDir: Option.some(dir) },
    ));

  it("зависшее хранилище не задерживает снимки и не плодит новых проверок", () =>
    run(
      ({ host, monitor, tick }) =>
        Effect.gen(function* () {
          yield* tick(Duration.sum(STATS_INTERVAL, SHARED_PROBE_TIMEOUT));
          const [first] = statsOf(yield* Queue.clear(monitor.reports));
          expect(first?.filesystems.map((fs) => fs.purposes)).toEqual([
            ["scratch", "steamClient"],
            ["library"],
          ]);
          yield* tick(
            Duration.times(
              Duration.sum(STATS_INTERVAL, SHARED_PROBE_TIMEOUT),
              2,
            ),
          );
          expect(statsOf(yield* Queue.clear(monitor.reports))).toHaveLength(1);
          // Висит первая проверка; следующие снимки ждут её, а не начинают свою.
          expect(host.probed.filter((path) => path === marker)).toHaveLength(1);
        }),
      (host) => {
        mount(host);
        host.hang.add(marker);
      },
      { sharedLibraryDir: Option.some(dir) },
    ));
});

describe("defaultHostProbe", () => {
  it("читает файлы, каталоги, ФС и mtime; ошибки — undefined/пусто", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cg-host-probe-"));
    try {
      await Bun.write(join(dir, "b.txt"), "hello\n");
      await Bun.write(join(dir, "a.txt"), "");
      const probe = defaultHostProbe;
      const result = await Effect.runPromise(
        Effect.all({
          text: probe.readText(join(dir, "b.txt")),
          missingText: probe.readText(join(dir, "nope")),
          list: probe.listDir(dir),
          missingList: probe.listDir(join(dir, "nope")),
          fs: probe.fsInfo(dir),
          missingFs: probe.fsInfo(join(dir, "nope")),
          mtime: probe.mtime(join(dir, "b.txt")),
          missingMtime: probe.mtime(join(dir, "nope")),
        }),
      );
      expect(result.text).toBe("hello\n");
      expect(result.missingText).toBeUndefined();
      expect(result.list).toEqual(["a.txt", "b.txt"]);
      expect(result.missingList).toEqual([]);
      expect(result.fs?.dev).toBe((await stat(dir)).dev);
      expect(result.fs?.totalBytes).toBeGreaterThan(0);
      expect(result.fs?.freeBytes).toBeGreaterThan(0);
      expect(result.fs?.usedBytes).toBeGreaterThanOrEqual(0);
      expect(result.missingFs).toBeUndefined();
      expect(result.mtime).toEqual((await stat(join(dir, "b.txt"))).mtime);
      expect(result.missingMtime).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
