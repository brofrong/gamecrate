// Общая обвязка тестов установщика: фейк Docker и хоста, TestClock-прогон
// сервиса, заготовки команд и отчётов.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { AgentCommand, AgentReport, ProfileCommit } from "@cg/rpc";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Logger,
  Option,
  Queue,
  References,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { AgentConfig, type AgentConfigValues } from "../../src/config";
import {
  type ContainerInfo,
  type ContainerSpec,
  DockerClient,
  DockerError,
  type DockerClientShape,
  type DockerLogLine,
  type OverlayVolumeSpec,
} from "../../src/DockerClient";
import {
  DownloadingBytes,
  Installer,
  type InstallerShape,
} from "../../src/Installer";
import { LogSink, type LogSinkShape } from "../../src/logs/LogSink";
import { PACK_OUTPUT } from "../../src/profile/HomeProfile";
import { ProfileCommitter } from "../../src/profile/ProfileCommitter";
import {
  ProfileStore,
  ProfileStoreError,
} from "../../src/profile/ProfileStore";
import { DiskSpaceError, FreeSpace } from "../../src/DiskSpace";
import { CONNECTION_LOG } from "../../src/steam/connectionLog";
import { CONTENT_LOG } from "../../src/installer/slowServer";
import {
  PrefixTemplates,
  type TemplateOutcome,
} from "../../src/PrefixTemplate";
import { treeBytes } from "../../src/installer/disk";
import {
  SHARED_MARKER,
  ShareCommand,
  type ShareCommandShape,
  ShareError,
} from "../../src/SharedLibrary";
import { tarOfFile, testConfig, unusedDocker } from "../fakes";

/**
 * Хранилище в тестах — обычный каталог, команды синхронные (промис в цикле на
 * TestClock недетерминирован). `mv -T` — через `rename`: у BSD `mv` нет `-T`.
 */
export const syncShare: ShareCommandShape = {
  run: (argv) =>
    Effect.try({
      try: () => {
        if (argv[0] === "mv" && argv[1] === "-T") {
          renameSync(argv[2] ?? "", argv[3] ?? "");
          return;
        }
        const result = Bun.spawnSync([...argv], { stderr: "pipe" });
        if (result.exitCode !== 0)
          throw new Error(`${argv[0]}: ${result.stderr.toString()}`);
      },
      catch: (error) => new ShareError({ message: String(error) }),
    }),
  exists: (path) => Effect.sync(() => existsSync(path)),
  list: (path) =>
    Effect.sync(() => (existsSync(path) ? readdirSync(path) : [])),
  treeBytes: (path) => Effect.sync(() => treeBytes(path)),
};

export const fixture = (name: string) =>
  readFileSync(
    new URL(`../fixtures/steam-logs/${name}`, import.meta.url),
    "utf8",
  );

/** Строка принятого входа (снято с живого клиента). */
export const LOGGED_ON = fixture("connection_log_logged_on.txt");
/** Клиент ждёт учётных данных: никакого входа нет. */
export const WAITING_FOR_CREDENTIALS = fixture("connection_log_waiting.txt");

export const bytes = (text: string) => new TextEncoder().encode(text);
export const STEAMAPPS = "/home/ubuntu/.local/share/Steam/steamapps";

/** `appmanifest_*.acf` в формате Steam (вложенный блок — как у настоящего). */
export const acf = (fields: Record<string, string>) =>
  [
    '"AppState"',
    "{",
    ...Object.entries(fields).map(([key, value]) => `\t"${key}"\t\t"${value}"`),
    '\t"InstalledDepots"',
    "\t{",
    '\t\t"1"',
    "\t\t{",
    '\t\t\t"manifest"\t\t"42"',
    '\t\t\t"size"\t\t"999"',
    "\t\t}",
    "\t}",
    "}",
    "",
  ].join("\n");

export const installed = (appId: number, installdir: string, extra = {}) =>
  acf({
    appid: String(appId),
    Universe: "1",
    name: installdir,
    StateFlags: "4",
    installdir,
    SizeOnDisk: "1000",
    buildid: "1",
    ...extra,
  });

/** Манифест игры в библиотеке: Steam обновляет её только при запуске. */
export const updatedOnLaunch = (manifest = "") =>
  manifest.replace(/\}\n$/, '\t"AutoUpdateBehavior"\t\t"1"\n}\n');

/** `rm -rf` от root: права каталогов не мешают (агенту, uid 1000, — мешают). */
export const rootRm = (path: string) => {
  const unlock = (dir: string) => {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat?.isDirectory() !== true) return;
    chmodSync(dir, 0o755);
    for (const entry of readdirSync(dir)) unlock(join(dir, entry));
  };
  unlock(path);
  rmSync(path, { recursive: true, force: true });
};

/** Фейковый dockerd (с «Steam» в контейнере), хранилище профилей и оркестратор. */
export const makeFake = () => {
  const root = mkdtempSync(join(tmpdir(), "cg-installer-"));
  const library = join(root, "library");
  const lower = join(library, "steamapps");
  const installScratch = join(root, "install");
  const scratch = join(root, "scratch");
  const shared = join(root, "shared");
  mkdirSync(join(lower, "common"), { recursive: true });
  mkdirSync(installScratch);
  mkdirSync(scratch);
  mkdirSync(shared);
  writeFileSync(join(shared, SHARED_MARKER), "");
  const state = {
    root,
    library,
    lower,
    installScratch,
    /** Общая библиотека (с маркером); агенту видна только с опцией `shared`. */
    shared,
    /** Тома overlay, которые создавал установщик. */
    volumes: [] as OverlayVolumeSpec[],
    /** SCRATCH_DIR (NVMe): там слой клиента установщика, `.install/<jobId>`. */
    scratch,
    /** `remove` этого контейнера падает (контейнер остаётся, тома смонтированы). */
    failRemove: undefined as string | undefined,
    /** Помощник `delete-game` выходит с этим кодом, ничего не удалив (0 — удаляет). */
    deleteHelperExit: 0,
    /** `wait` помощника `delete-game` бросает (дефект, не `DockerError`) — симулирует баг. */
    deleteHelperDefect: false,
    calls: [] as string[],
    dockerCalls: 0,
    created: [] as ContainerSpec[],
    put: [] as Array<{ container: string; path: string; tar: Uint8Array }>,
    /** Что отдаёт `cat` манифеста целевой игры (нет — файла нет). */
    manifest: undefined as string | undefined,
    /** Манифест рантайма Proton (4183110) в контейнере; нет — рантайма нет. */
    runtime: undefined as string | undefined,
    /** Код копирования обновлённого рантайма в контейнере. */
    runtimeCopyExit: 0,
    /** Что отдаёт grep строк байтов/состояния всех `appmanifest_*.acf`. */
    allManifests: "",
    /** Контейнер установщика исчез: exec отвечает 409. */
    gone: false,
    /** Код выхода помощника, который рвёт зависшие соединения. */
    resetExit: 0,
    /** `putArchive` заготовки падает дефектом (ошибка в коде, не в Docker). */
    dieOnStub: false,
    /** `putArchive` посева входа в `/home/ubuntu` отвечает ошибкой Docker (не 404). */
    failSeed: false,
    /** Контейнеры `cg.install`, оставшиеся с прошлого запуска. */
    existing: [] as ContainerInfo[],
    /** Живые контейнеры с меткой `cg.app` (сессии игр) — защита `DeleteGame`. */
    appContainers: [] as ContainerInfo[],
    labelledVolumes: [] as Array<{
      name: string;
      labels: Record<string, string>;
    }>,
    /** Содержимое библиотеки в момент каждого `removeVolume`. */
    libraryAtRemoveVolume: [] as Array<Array<string>>,
    profiles: { "profiles/u1/v7.cgp": bytes("profile-v7-tar") } as Record<
      string,
      Uint8Array
    >,
    commits: [] as ProfileCommit[],
    /** Файлы дома контейнера по полному пути; остальных нет. */
    home: {} as Record<string, string>,
    /**
     * Журнал подключения клиента Steam: растёт по ходу теста.
     * По умолчанию пуст до старта контейнера (без осевших строк шаблона).
     */
    connectionLog: "",
    /**
     * `start` сразу дописывает в журнал принятый вход (симулирует клиента,
     * который мгновенно вошёл сохранённым токеном) — так большинству тестов
     * не нужно заботиться о детекции входа; тесты самой детекции отключают.
     */
    autoLogin: true,
    /** Журнал загрузок клиента Steam (`content_log.txt`). */
    contentLog: "",
    /** `/proc/net/tcp` контейнера установки. */
    netTcp: "",
    /** Адреса серверов Steam: ответы `getent ahostsv4` в контейнере. */
    dns: {} as Record<string, ReadonlyArray<string>>,
    /** Код помощника, который закрывает сервер Steam. */
    blockHelperExit: 0,
    /** `logLines(follow: false)` отдаёт это (дочитывание хвоста контейнера). */
    containerLogLines: [] as DockerLogLine[],
  };
  /** Свободно на ФС scratch (`FreeSpace`) и каталоги, которые проверялись. */
  const disk = {
    freeBytes: 1024 * 1024 * 1024 * 1024,
    /** statfs не удался. */
    fail: false,
    checked: [] as string[],
  };
  const record = (call: string) => {
    state.dockerCalls++;
    state.calls.push(call);
  };
  const specs = new Map<string, ContainerSpec>();
  const docker: DockerClientShape = {
    ...unusedDocker,
    create: (spec) =>
      Effect.sync(() => {
        record(`create ${spec.name}`);
        state.created.push(spec);
        specs.set(spec.name, spec);
        return `id-${spec.name}`;
      }),
    start: (name) =>
      Effect.sync(() => {
        record(`start ${name}`);
        if (state.autoLogin && name.startsWith("cg-install-"))
          state.connectionLog += LOGGED_ON;
      }),
    wait: (name) =>
      Effect.sync(() => {
        record(`wait ${name}`);
        // Помощник очистки: `rm -rf <путь>…` от root.
        const entrypoint = specs.get(name)?.entrypoint ?? [];
        if (specs.get(name)?.labels["cg.helper"] === "reset-connections")
          return state.resetExit;
        if (specs.get(name)?.labels["cg.helper"] === "delete-game") {
          if (state.deleteHelperDefect)
            throw new Error("unexpected helper bug");
          if (state.deleteHelperExit !== 0) return state.deleteHelperExit;
        }
        if (specs.get(name)?.labels["cg.helper"] === "block-server")
          return state.blockHelperExit;
        if (entrypoint[0] === "rm")
          for (const path of entrypoint.slice(2)) rootRm(path);
        return 0;
      }),
    stop: (name, timeoutSec) =>
      Effect.sync(() => record(`stop ${name} ${timeoutSec}`)),
    remove: (name) =>
      Effect.suspend(() => {
        record(`remove ${name}`);
        return name === state.failRemove
          ? Effect.fail(
              new DockerError({
                operation: "remove",
                status: 500,
                message: "device or resource busy",
              }),
            )
          : Effect.void;
      }),
    listByLabel: (label) =>
      Effect.sync(() => {
        record(`list ${label}`);
        if (label === "cg.install") return state.existing;
        if (label === "cg.app") return state.appContainers;
        return [];
      }),
    createVolume: (volume) =>
      Effect.sync(() => {
        record(`createVolume ${volume.name}`);
        state.volumes.push(volume);
      }),
    removeVolume: (name) =>
      Effect.sync(() => {
        record(`removeVolume ${name}`);
        state.libraryAtRemoveVolume.push(tree(state.lower));
      }),
    listVolumes: (label) =>
      Effect.sync(() => {
        record(`listVolumes ${label}`);
        return label === "cg.install" ? state.labelledVolumes : [];
      }),
    volumeExists: (name) =>
      Effect.sync(() => {
        record(`volumeExists ${name}`);
        return false;
      }),
    // Хвосты контейнера. Записывается синхронно в момент вызова —
    // так тест видит точный порядок относительно `remove`/`stop`.
    logLines: (name, opts) => {
      record(`logLines ${name} follow=${opts.follow}`);
      return Stream.fromIterable(state.containerLogLines);
    },
    putArchive: (container, path, tar) =>
      Effect.suspend(() => {
        record(`putArchive ${container} ${path}`);
        if (state.dieOnStub && path === STEAMAPPS)
          throw new Error("unexpected bug");
        if (state.failSeed && path === "/home/ubuntu")
          return Effect.fail(
            new DockerError({
              operation: "putArchive",
              status: 500,
              message: "no space left on device",
            }),
          );
        state.put.push({ container, path, tar });
        return Effect.void;
      }),
    getArchive: (container, path) =>
      Effect.suspend(() => {
        record(`getArchive ${container} ${path}`);
        const file = state.home[path];
        if (file !== undefined)
          return Effect.succeed(
            tarOfFile(path.slice(path.lastIndexOf("/") + 1), bytes(file)),
          );
        if (path !== PACK_OUTPUT)
          return Effect.fail(
            new DockerError({
              operation: "getArchive",
              status: 404,
              message: "no such file",
            }),
          );
        return Effect.succeed(
          tarOfFile("cg-profile.tar", bytes("installer-home-tar")),
        );
      }),
    archiveSize: (container, path) =>
      Effect.suspend(() => {
        record(`archiveSize ${container} ${path}`);
        if (path === PACK_OUTPUT)
          return Effect.succeed(bytes("installer-home-tar").length);
        if (path === CONNECTION_LOG)
          return Effect.succeed(Buffer.byteLength(state.connectionLog));
        return Effect.fail(
          new DockerError({
            operation: "archiveSize",
            status: 404,
            message: "no such file",
          }),
        );
      }),
    exec: (name, cmd) =>
      Effect.suspend(() => {
        state.dockerCalls++;
        if (cmd[0]?.startsWith("/usr/local/bin/cg-"))
          state.calls.push(`exec ${name} ${cmd.join(" ")}`);
        if (state.gone)
          return Effect.fail(
            new DockerError({
              operation: "exec",
              status: 409,
              message: "container is not running",
            }),
          );
        if (cmd[0] === "tail") {
          const match = /^\+(\d+)$/.exec(cmd[2] ?? "");
          const log =
            cmd[3] === CONNECTION_LOG
              ? state.connectionLog
              : cmd[3] === CONTENT_LOG
                ? state.contentLog
                : undefined;
          if (match === null || log === undefined)
            return Effect.succeed({ exitCode: 2, stdout: "" });
          const skip = Number(match[1]) - 1;
          return Effect.succeed({ exitCode: 0, stdout: log.slice(skip) });
        }
        if (cmd[0] === "sh" && cmd[3] === "copy") {
          const [, , , , dir, appId, installDir, target] = cmd;
          state.calls.push(`copyRuntime ${name} ${dir} ${appId}`);
          if (state.runtimeCopyExit === 0)
            write(join(state.installScratch, "j1/apps/upper"), {
              [`${target}/appmanifest_${appId}.acf`]: state.runtime ?? "",
              [`${target}/common/${installDir}/run`]: "whole",
            });
          return Effect.succeed({
            exitCode: state.runtimeCopyExit,
            stdout: "",
          });
        }
        if (cmd[0] === "sh") {
          const expected = [
            "sh",
            "-c",
            `grep -sHE '"(StateFlags|BytesDownloaded|BytesToDownload|BytesStaged|BytesToStage)"' ${STEAMAPPS}/appmanifest_*.acf`,
          ];
          if (cmd.join("|") !== expected.join("|"))
            return Effect.succeed({ exitCode: 2, stdout: "" });
          return Effect.succeed({ exitCode: 0, stdout: state.allManifests });
        }
        if (cmd[0] === "getent") {
          const ips = state.dns[cmd[2] ?? ""] ?? [];
          return Effect.succeed({
            exitCode: ips.length === 0 ? 2 : 0,
            stdout: ips
              .flatMap((ip) => [`${ip}  STREAM ${cmd[2]}`, `${ip}  DGRAM`, ""])
              .join("\n"),
          });
        }
        if (cmd.join(" ") === "cat /proc/net/tcp")
          return Effect.succeed({ exitCode: 0, stdout: state.netTcp });
        if (cmd[0] === "cat") {
          if (
            cmd[1] === `${STEAMAPPS}/appmanifest_4183110.acf` &&
            state.runtime !== undefined
          )
            return Effect.succeed({ exitCode: 0, stdout: state.runtime });
          if (cmd.join(" ") !== `cat ${STEAMAPPS}/appmanifest_736260.acf`)
            return Effect.succeed({ exitCode: 2, stdout: "" });
          return Effect.succeed(
            state.manifest === undefined
              ? { exitCode: 1, stdout: "" }
              : { exitCode: 0, stdout: state.manifest },
          );
        }
        return Effect.succeed({ exitCode: 0, stdout: "" });
      }),
  };
  const store = ProfileStore.of({
    get: (objectKey) =>
      Effect.suspend(() => {
        state.calls.push(`store.get ${objectKey}`);
        const tar = state.profiles[objectKey];
        return tar === undefined
          ? Effect.fail(
              new ProfileStoreError({ operation: "get", message: "NoSuchKey" }),
            )
          : Effect.succeed(tar);
      }),
    put: (userId, tar) =>
      Effect.sync(() => {
        state.calls.push(`store.put ${userId}`);
        return {
          objectKey: `profiles/${userId}/new.cgp`,
          sizeBytes: tar.length,
        };
      }),
    remove: (objectKey) =>
      Effect.sync(() => void state.calls.push(`store.remove ${objectKey}`)),
    forget: (userId) =>
      Effect.sync(() => void state.calls.push(`store.forget ${userId}`)),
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
  return { state, docker, store, committer, disk };
};

export type Fake = ReturnType<typeof makeFake>;

/** Дерево каталога: `путь` для каталогов, `путь=содержимое` для файлов, `путь->цель` для ссылок. */
export const tree = (dir: string): Array<string> => {
  if (!existsSync(dir)) return [];
  const out: Array<string> = [];
  const walk = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      const name = relative(dir, full);
      if (entry.isSymbolicLink()) out.push(`${name}->`);
      else if (entry.isDirectory()) {
        out.push(`${name}/`);
        walk(full);
      } else out.push(`${name}=${readFileSync(full, "utf8")}`);
    }
  };
  walk(dir);
  return out.sort();
};

export const write = (base: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content);
  }
};

/** upper apps-слоя установки `jobId` (туда пишет Steam в контейнере). */
export const upperOf = (fake: Fake, jobId = "j1") =>
  join(fake.state.installScratch, jobId, "apps", "upper");

/** upper слоя клиента Steam установки `jobId` — на SCRATCH_DIR (NVMe). */
export const clientUpperOf = (fake: Fake, jobId = "j1") =>
  join(fake.state.scratch, ".install", jobId, "client", "upper");

/** Есть ли каталоги слоёв установки: [клиент на SCRATCH_DIR, apps на INSTALL_SCRATCH_DIR]. */
export const layerDirsExist = (fake: Fake, jobId = "j1") => [
  existsSync(join(fake.state.scratch, ".install", jobId)),
  existsSync(join(fake.state.installScratch, jobId)),
];

export interface Harness {
  readonly fake: Fake;
  readonly installer: InstallerShape;
  /**
   * Отчёты, накопившиеся к этому моменту, кроме `InstallStage` (этапы
   * проверяют свои тесты через `drainAll`).
   */
  readonly drain: Effect.Effect<Array<AgentReport>>;
  /** Все отчёты, накопившиеся к этому моменту. */
  readonly drainAll: Effect.Effect<Array<AgentReport>>;
  readonly tick: (duration: Duration.Input) => Effect.Effect<void>;
}

export const run = (
  body: (h: Harness) => Effect.Effect<void, unknown>,
  options: {
    readonly setup?: (fake: Fake) => void;
    readonly config?: Partial<AgentConfigValues>;
    /** Сюда пишется лог установщика (уровень и `Bun.inspect` сообщения); нет — лог выключен. */
    readonly logs?: Array<{ level: string; text: string }>;
    /**
     * Фейк `PrefixTemplates.ensure`: вызов пишется в журнал (`templates.ensure
     * <appId>`); нет — сервис по умолчанию (`skipped`, без записи).
     */
    readonly templates?: (
      appId: number,
      fake: Fake,
    ) => Effect.Effect<TemplateOutcome>;
    /** Фейк `PrefixTemplates.building`; нет — всегда `false`. */
    readonly templateBuilding?: (appId: number) => boolean;
    /** `LogSink`: нет — хвосты Steam/контейнера ничего не делают (как в проде без центральных логов). */
    readonly logSink?: LogSinkShape;
    /** `SHARED_LIBRARY_DIR` — `fake.state.shared`. */
    readonly shared?: boolean;
    /** Команды хранилища; нет — `syncShare`. */
    readonly share?: (fake: Fake) => ShareCommandShape;
  } = {},
) => {
  const fake = makeFake();
  options.setup?.(fake);
  const program = Effect.gen(function* () {
    const context = yield* Layer.build(
      Installer.layer.pipe(
        Layer.provide(Layer.succeed(DockerClient, fake.docker)),
        Layer.provide(Layer.succeed(ProfileStore, fake.store)),
        Layer.provide(Layer.succeed(ProfileCommitter, fake.committer)),
        Layer.provide(
          Layer.succeed(
            AgentConfig,
            testConfig({
              roles: ["worker", "gamestore"],
              libraryDir: fake.state.library,
              scratchDir: fake.state.scratch,
              installScratchDir: Option.some(fake.state.installScratch),
              ...(options.shared === true
                ? { sharedLibraryDir: Option.some(fake.state.shared) }
                : {}),
              ...options.config,
            }),
          ),
        ),
      ),
    );
    const installer = Context.get(context, Installer);
    const drainAll = Queue.clear(installer.reports);
    const drain = drainAll.pipe(
      Effect.map((reports) =>
        reports.filter((report) => report._tag !== "InstallStage"),
      ),
    );
    const tick = (duration: Duration.Input) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(duration);
        for (let i = 0; i < 300; i++) yield* Effect.yieldNow;
      });
    yield* tick("0 seconds");
    yield* body({ fake, installer, drain, drainAll, tick });
  });
  return Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(ShareCommand, options.share?.(fake) ?? syncShare),
      Effect.provideService(FreeSpace, (dir) =>
        Effect.suspend(() => {
          fake.disk.checked.push(dir);
          return fake.disk.fail
            ? Effect.fail(new DiskSpaceError({ dir, message: "EIO" }))
            : Effect.succeed(fake.disk.freeBytes);
        }),
      ),
      // Настоящая `downloadingBytes` — промис внутри цикла опроса на TestClock: гонка с реальным
      // event loop. Её проверяет installer/disk.test.ts без TestClock, а здесь опрос `watch`
      // получает синхронный обход тех же каталогов — детерминированно.
      Effect.provideService(DownloadingBytes, (dir) =>
        Effect.sync(() => {
          let total = 0;
          const walk = (path: string) => {
            let entries;
            try {
              entries = readdirSync(path, { withFileTypes: true });
            } catch {
              return;
            }
            for (const entry of entries) {
              const full = join(path, entry.name);
              if (entry.isDirectory()) walk(full);
              else if (entry.isFile()) {
                try {
                  total += statSync(full).size;
                } catch {
                  // гонка со Steam/права — пропускаем
                }
              }
            }
          };
          walk(dir);
          return total;
        }),
      ),
      (effect) => {
        const ensure = options.templates;
        const building = options.templateBuilding;
        return ensure === undefined && building === undefined
          ? effect
          : Effect.provideService(effect, PrefixTemplates, {
              ensure: (appId) =>
                ensure === undefined
                  ? Effect.succeed<TemplateOutcome>("skipped")
                  : Effect.suspend(() => {
                      fake.state.calls.push(`templates.ensure ${appId}`);
                      return ensure(appId, fake);
                    }),
              building: building ?? (() => false),
            });
      },
      (effect) => {
        const logs = options.logs;
        if (logs === undefined)
          return Effect.provideService(
            effect,
            References.MinimumLogLevel,
            "None",
          );
        const capture = Logger.make(({ logLevel, message }) => {
          logs.push({ level: logLevel, text: Bun.inspect(message) });
        });
        return effect.pipe(
          Effect.provide(Logger.layer([capture])),
          Effect.provideService(References.MinimumLogLevel, "All"),
        );
      },
      (effect) =>
        options.logSink === undefined
          ? effect
          : Effect.provideService(effect, LogSink, options.logSink),
      Effect.ensuring(
        Effect.sync(() =>
          rmSync(fake.state.root, { recursive: true, force: true }),
        ),
      ),
    ),
  );
};

export type InstallGame = Extract<AgentCommand, { _tag: "InstallGame" }>;

export const install: InstallGame = {
  _tag: "InstallGame",
  jobId: "j1",
  appId: 736260,
  userId: "u1",
  profile: { version: 7, objectKey: "profiles/u1/v7.cgp" },
  steamLogin: null,
  steamLoginTimeoutSeconds: 90,
};

export const callsFrom = (fake: Fake, from: string) =>
  fake.state.calls.slice(fake.state.calls.indexOf(from));

/** Steam докачал цель (и зависимость) в upper: манифесты со StateFlags 4 и каталоги. */
export const steamInstalls = (fake: Fake) => {
  const target = installed(736260, "Baba Is You", {
    SizeOnDisk: "88382496",
    buildid: "12345",
    BytesToDownload: "88382496",
    BytesDownloaded: "88382496",
  });
  write(upperOf(fake), {
    "appmanifest_736260.acf": target,
    "common/Baba Is You/Chowdren": "game",
    "common/Baba Is You/Data/levels.ld": "levels",
    "appmanifest_1628350.acf": installed(1628350, "SteamLinuxRuntime_sniper"),
    "common/SteamLinuxRuntime_sniper/run": "runtime",
  });
  fake.state.manifest = target;
};

/** Отчёт о сбое задачи `j1`. */
export const failed = (reason: string, jobId = "j1"): AgentReport => ({
  _tag: "InstallFailed",
  jobId,
  reason,
});

/** Слой библиотеки volatile: на диск его сбрасывает помощник до переноса. */
export const synced = ["remove", "create", "start", "wait", "remove"].map(
  (call) => `${call} cg-i-j1-sync`,
);

/** Контейнер `j1` и его тома удалены, затем scratch — помощником от root. */
export const removedWithScratch = [
  "remove cg-install-j1",
  "removeVolume cg-i-j1-client",
  "removeVolume cg-i-j1-apps",
  "remove cg-i-j1-cleanup",
  "create cg-i-j1-cleanup",
  "start cg-i-j1-cleanup",
  "wait cg-i-j1-cleanup",
  "remove cg-i-j1-cleanup",
];

/** Та же установка в общем режиме: оркестратор прислал рантаймы хранилища. */
export const sharedInstall = (
  runtimes: ReadonlyArray<string> = [],
): InstallGame => ({
  ...install,
  shared: { runtimes: [...runtimes] },
});

/** Сумма длин содержимого (тестовые файлы — ASCII, байт на символ). */
export const bytesOf = (...contents: ReadonlyArray<string>) =>
  contents.reduce((sum, text) => sum + text.length, 0);
