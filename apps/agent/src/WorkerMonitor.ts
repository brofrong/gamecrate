// Агент работает в контейнере, но `/proc/{stat,meminfo,cpuinfo,uptime}` и
// `/sys/block` там показывают хост, а SCRATCH_DIR, STEAM_CLIENT_DIR,
// LIBRARY_DIR и SHARED_LIBRARY_DIR смонтированы по тем же путям, что на хосте.
import { readdir, readFile, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentReport,
  type OwnGamePackage,
  WorkerHardware,
  WorkerStats,
  WorkerVersions,
} from "@cg/rpc";
import {
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Schema,
} from "effect";
import { AgentConfig } from "./config";
import { scanLibrary } from "./GameRemoval";
import {
  mergeOwnGames,
  scanOwnGames,
  scanSharedOwnGames,
} from "./ownGames/scan";
import {
  SHARED_MARKER,
  SHARED_PROBE_TIMEOUT,
  ShareCommand,
} from "./SharedLibrary";
import {
  classifyBlockDevice,
  NVIDIA_SMI_ARGS,
  NVIDIA_SMI_PROCESSES_ARGS,
  parseCpuInfo,
  parseCpuTimes,
  parseMeminfo,
  parseNvidiaSmi,
  cpuPercent as percentBetween,
} from "./hostProbe";

/** Оркестратор считает воркер онлайн по свежести этого снимка. */
export const STATS_INTERVAL = Duration.seconds(5);

/** Завис драйвер — снимок без GPU, а не без всего. */
export const NVIDIA_SMI_TIMEOUT = Duration.seconds(5);

/** `dev` (`stat().dev`) — для группировки каталогов по ФС. */
export type FsInfo = {
  readonly dev: number;
  readonly totalBytes: number;
  readonly usedBytes: number;
  readonly freeBytes: number;
};

/** Ничего не падает: сбой — `undefined` или пустой список, снимок покажет «нет данных». */
export interface HostProbeShape {
  readonly readText: (path: string) => Effect.Effect<string | undefined>;
  readonly listDir: (path: string) => Effect.Effect<ReadonlyArray<string>>;
  readonly fsInfo: (dir: string) => Effect.Effect<FsInfo | undefined>;
  readonly mtime: (path: string) => Effect.Effect<Date | undefined>;
  readonly nvidiaSmi: Effect.Effect<string | undefined>;
  /** Для замеров сессий. */
  readonly nvidiaSmiProcesses: Effect.Effect<string | undefined>;
}

const attempt = <A>(
  promise: (signal: AbortSignal) => PromiseLike<A>,
): Effect.Effect<A | undefined> =>
  Effect.tryPromise({ try: promise, catch: () => undefined }).pipe(
    Effect.orElseSucceed(() => undefined),
  );

/** По таймауту прерывание снимает `signal`, и Bun убивает процесс. */
const runNvidiaSmi = (args: ReadonlyArray<string>) =>
  attempt(async (signal) => {
    const proc = Bun.spawn(["nvidia-smi", ...args], {
      stdout: "pipe",
      stderr: "ignore",
      signal,
    });
    const [text, code] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    return code === 0 ? text : undefined;
  }).pipe(
    Effect.timeout(NVIDIA_SMI_TIMEOUT),
    Effect.orElseSucceed(() => undefined),
  );

export const defaultHostProbe: HostProbeShape = {
  readText: (path) => attempt(() => readFile(path, "utf8")),
  listDir: (path) =>
    attempt(() => readdir(path)).pipe(
      Effect.map((names) => (names ?? []).sort()),
    ),
  fsInfo: (dir) =>
    attempt(async () => {
      const [{ dev }, fs] = await Promise.all([stat(dir), statfs(dir)]);
      return {
        dev,
        totalBytes: fs.blocks * fs.bsize,
        usedBytes: (fs.blocks - fs.bfree) * fs.bsize,
        freeBytes: fs.bavail * fs.bsize,
      };
    }),
  mtime: (path) => attempt(async () => (await stat(path)).mtime),
  nvidiaSmi: runNvidiaSmi(NVIDIA_SMI_ARGS),
  nvidiaSmiProcesses: runNvidiaSmi(NVIDIA_SMI_PROCESSES_ARGS),
};

/** Тесты подменяют. */
export const HostProbe = Context.Reference<HostProbeShape>(
  "@cg/agent/HostProbe",
  { defaultValue: () => defaultHostProbe },
);

export interface WorkerMonitorShape {
  /**
   * Одним снимком ради одного вызова `nvidia-smi` на подключение. Схемно
   * невалидное поле — `undefined` с предупреждением: агент подключается без
   * него, а не падает (AgentConnect поля не требует).
   */
  readonly snapshot: Effect.Effect<{
    readonly hardware: WorkerHardware | undefined;
    readonly versions: WorkerVersions | undefined;
  }>;
  /** Хранится только последний снимок. */
  readonly reports: Queue.Dequeue<AgentReport>;
}

const firstNumber = (text: string | undefined) =>
  Number.parseFloat(text?.trim().split(/\s+/)[0] ?? "") || 0;

/**
 * Разборщики уже не пускают NaN и отрицательные байты, но лишняя проверка перед
 * кодированием в RPC дешевле отвалившегося соединения агента.
 */
const validOrWarn = <A>(
  schema: Schema.Schema<A>,
  value: A,
  what: string,
): Effect.Effect<A | undefined> =>
  Schema.is(schema)(value)
    ? Effect.succeed(value)
    : Effect.logWarning(`Invalid ${what} snapshot, omitting`, { value }).pipe(
        Effect.as(undefined),
      );

const make = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const probe = yield* HostProbe;
  const share = yield* ShareCommand;

  const smi = probe.nvidiaSmi.pipe(
    Effect.map((csv) => parseNvidiaSmi(csv ?? "")),
  );

  const disks = Effect.gen(function* () {
    const result: Array<WorkerHardware["disks"][number]> = [];
    for (const name of yield* probe.listDir("/sys/block")) {
      const base = `/sys/block/${name}`;
      const level = (yield* probe.readText(`${base}/md/level`))?.trim();
      const disk = classifyBlockDevice(name, {
        sizeSectors: firstNumber(yield* probe.readText(`${base}/size`)),
        rotational:
          (yield* probe.readText(`${base}/queue/rotational`))?.trim() === "1"
            ? 1
            : 0,
        mdLevel: level === undefined || level === "" ? null : level,
        slaves: yield* probe.listDir(`${base}/md/slaves`),
      });
      if (disk !== undefined) result.push(disk);
    }
    return result;
  });

  const snapshot = Effect.gen(function* () {
    const cpu = parseCpuInfo((yield* probe.readText("/proc/cpuinfo")) ?? "");
    const memory = parseMeminfo((yield* probe.readText("/proc/meminfo")) ?? "");
    const gpus = yield* smi;
    const hardwareResult = {
      cpuModel: cpu.model,
      cpuCores: cpu.cores,
      cpuThreads: cpu.threads,
      memoryBytes: memory.totalBytes,
      gpus: gpus.map((gpu) => ({
        name: gpu.name,
        memoryBytes: gpu.memoryTotalBytes ?? 0,
      })),
      disks: yield* disks,
    } satisfies WorkerHardware;

    const builtAt = yield* probe.mtime(config.steamClientDir);
    const versionsResult = {
      agentCommit: config.agentCommit,
      sessionImage: config.sessionImage,
      driver: gpus[0]?.driver ?? null,
      steamClientBuiltAt: builtAt?.toISOString() ?? null,
      agentVersion: config.cgVersion,
      // Агент этой сборки умеет игры EGS (Legendary): без флага оркестратор
      // не даёт воркеру ни сессий, ни установок EGS.
      egs: true,
    } satisfies WorkerVersions;

    return {
      hardware: yield* validOrWarn(
        WorkerHardware,
        hardwareResult,
        "worker hardware",
      ),
      versions: yield* validOrWarn(
        WorkerVersions,
        versionsResult,
        "worker versions",
      ),
    };
  });

  /**
   * Без маркера на месте хранилища — локальный диск: его место за общее не
   * выдаём. Зависшая на жёстком NFS проверка не задерживает снимок дольше
   * таймаута, а следующие снимки ждут её же, а не копят новые зависшие вызовы.
   */
  const monitorScope = yield* Effect.scope;
  let sharedProbe: Fiber.Fiber<FsInfo | undefined> | undefined;
  const sharedFsInfo = (dir: string) =>
    Effect.gen(function* () {
      sharedProbe ??= yield* Effect.gen(function* () {
        if ((yield* probe.mtime(join(dir, SHARED_MARKER))) === undefined)
          return undefined;
        return yield* probe.fsInfo(dir);
      }).pipe(Effect.forkIn(monitorScope));
      const result = yield* Fiber.join(sharedProbe).pipe(
        Effect.timeoutOption(SHARED_PROBE_TIMEOUT),
      );
      if (Option.isNone(result)) return undefined;
      sharedProbe = undefined;
      return result.value;
    });

  /**
   * Вызовы `ShareCommand` бросают зависший вызов по таймауту, и скан на
   * зависшем NFS завершается, а вызов остаётся висеть в ядре. Поэтому новый скан
   * начинается, только когда проверка маркера этого снимка прошла (`mounted`):
   * пока NFS висит, она ждёт свою первую зависшую проверку и новых сканов нет.
   * Таймаут ждёт только снимок, начавший скан; следующие лишь опрашивают его.
   */
  let sharedOwnScan: Fiber.Fiber<ReadonlyArray<OwnGamePackage>> | undefined;
  const sharedOwnGames = (dir: string, mounted: boolean) =>
    Effect.gen(function* () {
      let result: Option.Option<Exit.Exit<ReadonlyArray<OwnGamePackage>>>;
      if (sharedOwnScan !== undefined)
        result = Option.fromUndefinedOr(sharedOwnScan.pollUnsafe());
      else if (!mounted) return [];
      else {
        sharedOwnScan = yield* scanSharedOwnGames(share, dir).pipe(
          Effect.forkIn(monitorScope),
        );
        result = yield* Fiber.await(sharedOwnScan).pipe(
          Effect.timeoutOption(SHARED_PROBE_TIMEOUT),
        );
      }
      if (Option.isNone(result)) return [];
      sharedOwnScan = undefined;
      return Exit.isSuccess(result.value) ? result.value.value : [];
    });

  /**
   * Одна ФС — один элемент; недоступный каталог пропускается. Общую библиотеку
   * проверяет снимок (`shared`): её результат нужен и скану своих игр.
   */
  const filesystems = (shared: FsInfo | undefined) =>
    Effect.gen(function* () {
      const byDev = new Map<number, WorkerStats["filesystems"][number]>();
      const dirs: Array<
        readonly [
          WorkerStats["filesystems"][number]["purposes"][number],
          string,
        ]
      > = [
        ["scratch", config.scratchDir],
        ["steamClient", config.steamClientDir],
        ["library", config.libraryDir],
      ];
      // Старый оркестратор не знает `sharedLibrary` и отверг бы весь снимок.
      if (Option.isSome(config.sharedLibraryDir))
        dirs.push(["sharedLibrary", config.sharedLibraryDir.value]);
      for (const [purpose, dir] of dirs) {
        const info =
          purpose === "sharedLibrary" ? shared : yield* probe.fsInfo(dir);
        if (info === undefined) continue;
        const known = byDev.get(info.dev);
        if (known !== undefined) {
          byDev.set(info.dev, {
            ...known,
            purposes: [...known.purposes, purpose],
          });
          continue;
        }
        byDev.set(info.dev, {
          purposes: [purpose],
          totalBytes: info.totalBytes,
          usedBytes: info.usedBytes,
          freeBytes: info.freeBytes,
        });
      }
      return [...byDev.values()];
    });

  const readCpuTimes = probe
    .readText("/proc/stat")
    .pipe(Effect.map((text) => parseCpuTimes(text ?? "")));

  // Загрузка CPU — разность двух замеров, поэтому первый замер сейчас, а
  // первый снимок — через STATS_INTERVAL.
  let previous = yield* readCpuTimes;
  const sample = Effect.gen(function* () {
    const current = yield* readCpuTimes;
    const cpu = percentBetween(previous, current);
    previous = current;
    // Иначе `Option.isSome` ниже не сузит тип внутри замыкания `Effect.sync`.
    const gamesDir = config.gamesDir;
    const sharedDir = config.sharedLibraryDir;
    // Одна проверка маркера на снимок: вторая плодила бы зависшие вызовы.
    const shared = Option.isSome(sharedDir)
      ? yield* sharedFsInfo(sharedDir.value)
      : undefined;
    const stats: WorkerStats = {
      cpuPercent: cpu,
      memory: parseMeminfo((yield* probe.readText("/proc/meminfo")) ?? ""),
      gpus: (yield* smi).map((gpu) => ({
        utilPercent: gpu.utilPercent,
        encoderPercent: gpu.encoderPercent,
        temperatureC: gpu.temperatureC,
        memoryUsedBytes: gpu.memoryUsedBytes,
        memoryTotalBytes: gpu.memoryTotalBytes,
      })),
      filesystems: yield* filesystems(shared),
      uptimeSeconds: Math.floor(
        firstNumber(yield* probe.readText("/proc/uptime")),
      ),
      // Манифесты читаются с диска, а не через HostProbe: тот же разборщик,
      // что у удаления игр.
      ...(config.roles.includes("gamestore")
        ? {
            library: yield* Effect.sync(() =>
              scanLibrary(join(config.libraryDir, "steamapps")),
            ),
          }
        : {}),
      // Без GAMES_DIR и общей библиотеки поля нет вовсе, а не пустой список:
      // агент своих игр не умеет. Планировщик сравнивает список со
      // `StartSession.ownGame`.
      ...(config.roles.includes("worker") &&
      (Option.isSome(gamesDir) || Option.isSome(sharedDir))
        ? {
            ownGames: mergeOwnGames(
              Option.isSome(gamesDir)
                ? yield* Effect.sync(() => scanOwnGames(gamesDir.value))
                : [],
              Option.isSome(sharedDir)
                ? yield* sharedOwnGames(sharedDir.value, shared !== undefined)
                : [],
            ),
          }
        : {}),
    };
    return stats;
  });

  // Старый снимок бесполезен, пока OrchestratorLink его не забрал.
  const reports = yield* Queue.sliding<AgentReport>(1);
  yield* Effect.sleep(STATS_INTERVAL).pipe(
    Effect.andThen(sample),
    Effect.flatMap((stats) =>
      // Невалидный снимок при кодировании оборвал бы соединение; ждём следующий.
      Schema.is(WorkerStats)(stats)
        ? Queue.offer(reports, { _tag: "WorkerStats", stats })
        : Effect.logWarning("Invalid worker stats snapshot, dropping", {
            stats,
          }),
    ),
    // Сбой одного снимка не останавливает цикл.
    Effect.catchCause((cause) =>
      Effect.logWarning("Worker stats sample failed", { cause }),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  return { snapshot, reports } satisfies WorkerMonitorShape;
});

export class WorkerMonitor extends Context.Service<
  WorkerMonitor,
  WorkerMonitorShape
>()("@cg/agent/WorkerMonitor") {
  static readonly layer: Layer.Layer<WorkerMonitor, never, AgentConfig> =
    Layer.effect(WorkerMonitor, make);
}
