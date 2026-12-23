// Установка и удаление EGS-игры через Legendary: разбор вывода `cg-egs-install`, спека
// контейнера-установщика, жизненный цикл `install` для `job.egs` и удаление EGS-игры.
// Свой фейк вместо общего installer/harness.ts: Steam-ветки здесь не задействованы,
// только `job.egs`/`findEgsGame`.
import { describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentCommand,
  type AgentReport,
  epicInstallLoginReason,
} from "@cg/rpc";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Logger,
  Option,
  Queue,
  Redacted,
  References,
} from "effect";
import { TestClock } from "effect/testing";
import { AgentConfig, type AgentConfigValues } from "../../src/config";
import {
  type ContainerSpec,
  DockerClient,
  DockerError,
  type DockerClientShape,
} from "../../src/DockerClient";
import {
  EGS_CODE_DIR,
  EGS_CODE_FILE,
  egsGameDir,
  egsInstallSpec,
  parseLegendaryLine,
} from "../../src/egs/EgsGames";
import { FreeSpace } from "../../src/DiskSpace";
import { TRASH_DIR } from "../../src/GameRemoval";
import {
  Installer,
  type InstallerShape,
  installReasons,
} from "../../src/Installer";
import {
  EGS_PROTON_BUILD,
  PrefixTemplates,
  type TemplateOutcome,
} from "../../src/PrefixTemplate";
import { SHARED_MARKER, ShareCommand } from "../../src/SharedLibrary";
import { ProfileCommitter } from "../../src/profile/ProfileCommitter";
import { ProfileStore } from "../../src/profile/ProfileStore";
import { testConfig, unusedDocker } from "../fakes";
import { syncShare, tree } from "./harness";

/**
 * Поля заголовка ustar (смещения как в `src/profile/codec.ts`): имя,
 * права и владелец — для проверки, что код обмена кладётся файлом с
 * ожидаемыми именем/правами/владельцем.
 */
const decodeTarEntry = (tar: Uint8Array) => {
  const decoder = new TextDecoder();
  const field = (start: number, length: number) =>
    decoder.decode(tar.subarray(start, start + length)).replace(/\0.*$/s, "");
  return {
    name: field(0, 100),
    mode: Number.parseInt(field(100, 8), 8),
    uid: Number.parseInt(field(108, 8), 8),
    gid: Number.parseInt(field(116, 8), 8),
  };
};

/** Фейковый dockerd для установщика EGS: контейнер только пишет в логи, остальное — записи вызовов. */
const makeFake = () => {
  const root = mkdtempSync(join(tmpdir(), "cg-egs-installer-"));
  const library = join(root, "library");
  const installScratch = join(root, "install");
  const shared = join(root, "shared");
  mkdirSync(join(library, "steamapps"), { recursive: true });
  mkdirSync(installScratch, { recursive: true });
  mkdirSync(shared);
  writeFileSync(join(shared, SHARED_MARKER), "");
  const state = {
    root,
    library,
    installScratch,
    /** Общая библиотека (с маркером); агенту видна только с опцией `shared`. */
    shared,
    calls: [] as string[],
    created: [] as ContainerSpec[],
    put: [] as Array<{ container: string; path: string; tar: Uint8Array }>,
    /** Строки вывода `cg-egs-install`, которые отдаёт `logs` (накопительно). */
    log: "",
    /** `logs`/`exec` отвечают 404/409 — контейнер исчез. */
    gone: false,
    running: true,
    /**
     * Код выхода контейнера, который отдаёт `docker.wait`: итог решает он (`3` — отказ
     * входа; успех — только `0` вместе с маркером Done в логе).
     */
    exitCode: 0,
    /**
     * Строка, которую `inspect` дописывает в `log` сам, в момент вызова —
     * воспроизводит гонку `logs`/`inspect`: маркер появляется только между
     * последним `logs` цикла и этим `inspect`, так что агент видит его лишь
     * при повторном чтении после обнаружения вышедшего контейнера.
     */
    revealOnInspect: undefined as string | undefined,
  };
  const docker: DockerClientShape = {
    ...unusedDocker,
    create: (spec) =>
      Effect.sync(() => {
        state.calls.push(`create ${spec.name}`);
        state.created.push(spec);
        return `id-${spec.name}`;
      }),
    start: (name) => Effect.sync(() => void state.calls.push(`start ${name}`)),
    stop: (name, timeoutSec) =>
      Effect.sync(() => void state.calls.push(`stop ${name} ${timeoutSec}`)),
    remove: (name) =>
      Effect.sync(() => void state.calls.push(`remove ${name}`)),
    putArchive: (container, path, tar) =>
      Effect.sync(() => {
        state.calls.push(`putArchive ${container} ${path}`);
        state.put.push({ container, path, tar });
      }),
    logs: (name) =>
      Effect.suspend(() => {
        state.calls.push(`logs ${name}`);
        if (state.gone)
          return Effect.fail(
            new DockerError({
              operation: "logs",
              status: 404,
              message: "no such container",
            }),
          );
        return Effect.succeed(state.log);
      }),
    exec: (name, cmd) =>
      Effect.suspend(() => {
        state.calls.push(`exec ${name} ${cmd.join(" ")}`);
        if (state.gone)
          return Effect.fail(
            new DockerError({
              operation: "exec",
              status: 409,
              message: "container is not running",
            }),
          );
        return Effect.succeed({ exitCode: 0, stdout: "" });
      }),
    inspect: (name) =>
      Effect.sync(() => {
        state.calls.push(`inspect ${name}`);
        if (state.revealOnInspect !== undefined) {
          state.log += state.revealOnInspect;
          state.revealOnInspect = undefined;
        }
        return state.gone
          ? undefined
          : { name, labels: {}, running: state.running };
      }),
    wait: (name) =>
      Effect.sync(() => {
        state.calls.push(`wait ${name}`);
        return state.exitCode;
      }),
    listByLabel: () => Effect.succeed([]),
    listVolumes: () => Effect.succeed([]),
  };
  const store = ProfileStore.of({
    get: () => Effect.die(new Error("unexpected ProfileStore.get")),
    put: () => Effect.die(new Error("unexpected ProfileStore.put")),
    remove: () => Effect.die(new Error("unexpected ProfileStore.remove")),
    forget: () => Effect.die(new Error("unexpected ProfileStore.forget")),
  });
  const committer = ProfileCommitter.of({
    commit: () => Effect.die(new Error("unexpected ProfileCommitter.commit")),
    attach: () => Effect.void,
  });
  return { state, docker, store, committer };
};

type Fake = ReturnType<typeof makeFake>;

interface Harness {
  readonly fake: Fake;
  readonly installer: InstallerShape;
  readonly drain: Effect.Effect<Array<AgentReport>>;
  readonly tick: (duration: Duration.Input) => Effect.Effect<void>;
}

const run = (
  body: (h: Harness) => Effect.Effect<void, unknown>,
  options: {
    readonly config?: Partial<AgentConfigValues>;
    readonly logs?: Array<{ level: string; text: string }>;
    /** `SHARED_LIBRARY_DIR` — `fake.state.shared`. */
    readonly shared?: boolean;
    /** Фейк `PrefixTemplates.ensure`; нет — `skipped`. */
    readonly templates?: (
      appId: number,
      fake: Fake,
    ) => Effect.Effect<TemplateOutcome>;
  } = {},
) => {
  const fake = makeFake();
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
    const drain = Queue.clear(installer.reports).pipe(
      Effect.map((reports) =>
        reports.filter((report) => report._tag !== "InstallStage"),
      ),
    );
    const tick = (duration: Duration.Input) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(duration);
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
      });
    yield* tick("0 seconds");
    yield* body({ fake, installer, drain, tick });
  });
  return Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(FreeSpace, (dir) =>
        Effect.sync(() => void dir).pipe(Effect.as(1024 * 1024 * 1024 * 1024)),
      ),
      Effect.provideService(ShareCommand, syncShare),
      Effect.provideService(PrefixTemplates, {
        ensure: (appId) =>
          options.templates?.(appId, fake) ??
          Effect.succeed<TemplateOutcome>("skipped"),
        building: () => false,
      }),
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
      Effect.ensuring(
        Effect.sync(() =>
          rmSync(fake.state.root, { recursive: true, force: true }),
        ),
      ),
    ),
  );
};

type InstallGame = Extract<AgentCommand, { _tag: "InstallGame" }>;

const install: InstallGame = {
  _tag: "InstallGame",
  jobId: "j1",
  appId: 42,
  userId: "u1",
  profile: null,
  steamLogin: null,
  steamLoginTimeoutSeconds: 90,
  egs: {
    appName: "Hazelnut",
    exchangeCode: Redacted.make("EXCH-SECRET"),
    update: false,
  },
};

const failed = (reason: string, jobId = "j1"): AgentReport => ({
  _tag: "InstallFailed",
  jobId,
  reason,
});

/**
 * Ждёт `count` отчётов по реальному времени (как в removal.test.ts):
 * уборка scratch-каталога после отказа/завершения EGS-установки и уборка
 * библиотеки при `DeleteGame` — настоящий `fs`-промис, `TestClock` его не
 * продвигает.
 */
const awaitReports = (h: Harness, count: number) =>
  Effect.gen(function* () {
    const out: Array<AgentReport> = [];
    for (let i = 0; i < 400 && out.length < count; i++) {
      out.push(...(yield* h.drain));
      if (out.length < count) yield* Effect.promise(() => Bun.sleep(5));
    }
    return out;
  });

describe("parseLegendaryLine", () => {
  it("parses real Legendary 0.21.1 log lines (name/level prefix, stderr) and our own stdout markers", () => {
    // Настоящие строки Legendary 0.21.1: `[%(name)s] %(levelname)s: %(message)s`, в stderr.
    expect(
      parseLegendaryLine(
        "[cli] INFO: Download size: 812.33 MiB (Compression savings: 45.1%)",
      ),
    ).toEqual({
      _tag: "Size",
      downloadBytes: Math.round(812.33 * 1024 * 1024),
    });
    expect(parseLegendaryLine("Download size: 1.00 GiB")).toEqual({
      _tag: "Size",
      downloadBytes: 1024 * 1024 * 1024,
    });
    expect(parseLegendaryLine("Download size: 500.00 KiB")).toEqual({
      _tag: "Size",
      downloadBytes: 500 * 1024,
    });
    // Прогресс — дефис, не `=` (тот у строки `Progress:`, которая агенту не нужна).
    expect(
      parseLegendaryLine(
        "[DLManager] INFO:  - Downloaded: 22.73 MiB, Written: 40.01 MiB",
      ),
    ).toEqual({
      _tag: "Progress",
      downloadedBytes: Math.round(22.73 * 1024 * 1024),
    });
    expect(
      parseLegendaryLine(
        "[DLManager] INFO: = Progress: 12.34% (100/810), Running for 00:01:02, ETA: 00:07:10",
      ),
    ).toBeUndefined();
    // Свои маркеры скрипта — в stdout, без префикса логгера.
    expect(
      parseLegendaryLine("CG-EGS-DONE version=1.0.3 size=104857600"),
    ).toEqual({
      _tag: "Done",
      version: "1.0.3",
      sizeBytes: 104857600,
    });
    expect(parseLegendaryLine("CG-EGS-LOGIN-FAILED")).toEqual({
      _tag: "LoginFailed",
    });
    expect(
      parseLegendaryLine("[cli] some unrelated Legendary log line"),
    ).toBeUndefined();
    expect(parseLegendaryLine("")).toBeUndefined();
  });
});

describe("egsInstallSpec", () => {
  it("has no GPU, 2 GiB shm, legendary tmpfs and no exchange code in env", () => {
    const config = testConfig({
      installScratchDir: Option.some("/raid/install"),
    });
    const spec = egsInstallSpec(config, {
      jobId: "j1",
      appId: 42,
      appName: "Hazelnut",
      update: false,
    });
    expect(spec.gpus).toBe(false);
    expect(spec.shmSizeBytes).toBe(2 * 1024 * 1024 * 1024);
    expect(spec.tmpfs["/run/cg-legendary"]).toBe("mode=0700,uid=1000,size=64m");
    expect(spec.env).toEqual({
      CG_EGS_APP: "Hazelnut",
      CG_EGS_MODE: "install",
    });
    expect(JSON.stringify(spec)).not.toContain("EXCH");
    expect(spec.labels).toEqual({ "cg.install": "j1", "cg.app": "42" });
    expect(spec.name).toBe("cg-i-j1");
  });

  it("binds the install scratch dir for a fresh install and the game dir for an update", () => {
    const config = testConfig({
      installScratchDir: Option.some("/raid/install"),
      libraryDir: "/raid/lib",
    });
    const fresh = egsInstallSpec(config, {
      jobId: "j1",
      appId: 42,
      appName: "Hazelnut",
      update: false,
    });
    expect(fresh.binds).toEqual(["/raid/install/egs-j1:/install"]);
    const update = egsInstallSpec(config, {
      jobId: "j2",
      appId: 42,
      appName: "Hazelnut",
      update: true,
    });
    expect(update.binds).toEqual([
      "/raid/lib/steamapps/egs/Hazelnut:/install/Hazelnut",
    ]);
    expect(update.env).toEqual({
      CG_EGS_APP: "Hazelnut",
      CG_EGS_MODE: "update",
    });
  });
});

describe("Installer install (EGS)", () => {
  it("puts the exchange code file before start", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        expect(h.fake.state.calls).toEqual([
          "create cg-i-j1",
          "putArchive cg-i-j1 /var/lib/cg-egs",
          "start cg-i-j1",
          "logs cg-i-j1",
          "inspect cg-i-j1",
        ]);
      }),
    ));

  it("puts the exchange code as a 0400 file owned by uid/gid 1000", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        expect(h.fake.state.put).toHaveLength(1);
        const { container, path, tar } = h.fake.state.put[0]!;
        expect(container).toBe("cg-i-j1");
        expect(path).toBe(EGS_CODE_DIR);
        expect(decodeTarEntry(tar)).toEqual({
          name: EGS_CODE_FILE,
          mode: 0o400,
          uid: 1000,
          gid: 1000,
        });
      }),
    ));

  it("reports progress and finishes with buildId, moves the game and writes app.json", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        h.fake.state.log =
          "[cli] INFO: Download size: 100.00 MiB (Compression savings: 45.1%)\n";
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([]);
        h.fake.state.log +=
          "[DLManager] INFO:  - Downloaded: 50.00 MiB, Written: 50.00 MiB\n";
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: Math.round(50 * 1024 * 1024),
            bytesTotal: Math.round(100 * 1024 * 1024),
          },
        ]);
        // Файл игры, который должен оказаться в библиотеке после переноса.
        const scratchApp = join(
          h.fake.state.installScratch,
          "egs-j1",
          "Hazelnut",
        );
        mkdirSync(scratchApp, { recursive: true });
        writeFileSync(join(scratchApp, "game.bin"), "game");
        h.fake.state.log += "CG-EGS-DONE version=1.0.3 size=104857600\n";
        // Скрипт печатает маркер и завершается — EXIT-ловушка разлогинивается
        // и контейнер выходит (0); до этого момента итог не решается.
        h.fake.state.running = false;
        yield* h.tick("2 seconds");
        expect(yield* awaitReports(h, 1)).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j1",
            sizeBytes: 104857600,
            buildId: "1.0.3",
          },
        ]);
        expect(h.installer.running()).toEqual([]);
        const config = testConfig({ libraryDir: h.fake.state.library });
        const gameDir = egsGameDir(config, "Hazelnut");
        expect(existsSync(join(gameDir, "game.bin"))).toBe(true);
        const appFile = JSON.parse(
          readFileSync(join(gameDir, ".cg-egs/app.json"), "utf8"),
        );
        expect(appFile).toEqual({
          appId: 42,
          appName: "Hazelnut",
          version: "1.0.3",
        });
        // Scratch убирается уже после отчёта `InstallFinished`, поэтому ждём, а не проверяем сразу.
        const scratch = join(h.fake.state.installScratch, "egs-j1");
        for (let i = 0; i < 400 && existsSync(scratch); i++) {
          yield* Effect.promise(() => Bun.sleep(5));
        }
        expect(existsSync(scratch)).toBe(false);
      }),
    ));

  it("moves a leftover copy of the same game to the shared library trash and empties it", () =>
    run((h) =>
      Effect.gen(function* () {
        const config = testConfig({ libraryDir: h.fake.state.library });
        const target = egsGameDir(config, "Hazelnut");
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, "old.bin"), "old");
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        const scratchApp = join(
          h.fake.state.installScratch,
          "egs-j1",
          "Hazelnut",
        );
        mkdirSync(scratchApp, { recursive: true });
        writeFileSync(join(scratchApp, "game.bin"), "game");
        h.fake.state.log = "CG-EGS-DONE version=1.0.3 size=104857600\n";
        h.fake.state.running = false;
        yield* h.tick("2 seconds");
        expect(yield* awaitReports(h, 1)).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j1",
            sizeBytes: 104857600,
            buildId: "1.0.3",
          },
        ]);
        expect(existsSync(join(target, "game.bin"))).toBe(true);
        expect(existsSync(join(target, "old.bin"))).toBe(false);
        // Корзина — `<libraryDir>/.trash` (не `steamapps/.trash`), и очищена
        // после переноса, а не просто получила вторую копию.
        expect(
          existsSync(join(h.fake.state.library, "steamapps", TRASH_DIR)),
        ).toBe(false);
        const trash = join(h.fake.state.library, TRASH_DIR);
        expect(existsSync(trash) ? readdirSync(trash) : []).toEqual([]);
      }),
    ));

  it("a done marker that only appears in the final log read (after the container exits) still finishes the install", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        const scratchApp = join(
          h.fake.state.installScratch,
          "egs-j1",
          "Hazelnut",
        );
        mkdirSync(scratchApp, { recursive: true });
        writeFileSync(join(scratchApp, "game.bin"), "game");
        // Гонка logs/inspect: контейнер уже не работает, но лог ещё пуст —
        // маркер появится только при повторном чтении после `inspect`.
        h.fake.state.running = false;
        h.fake.state.revealOnInspect =
          "CG-EGS-DONE version=1.0.3 size=104857600\n";
        yield* h.tick("2 seconds");
        expect(yield* awaitReports(h, 1)).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j1",
            sizeBytes: 104857600,
            buildId: "1.0.3",
          },
        ]);
      }),
    ));

  it("stalled download is interrupted once per window", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        h.fake.state.log =
          "[cli] INFO: Download size: 100.00 MiB (Compression savings: 45.1%)\n" +
          "[DLManager] INFO:  - Downloaded: 10.00 MiB, Written: 10.00 MiB\n";
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: Math.round(10 * 1024 * 1024),
            bytesTotal: Math.round(100 * 1024 * 1024),
          },
        ]);
        // 5 минут без роста — один `exec pkill`.
        yield* h.tick("5 minutes");
        expect(h.fake.state.calls.filter((c) => c.includes("pkill"))).toEqual([
          "exec cg-i-j1 pkill -INT -f legendary (install|update)",
        ]);
        // Окно начинается заново: ещё 5 минут без роста — вторая попытка.
        yield* h.tick("5 minutes");
        expect(
          h.fake.state.calls.filter((c) => c.includes("pkill")),
        ).toHaveLength(2);
      }),
    ));

  it("login failure (exit 3) fails with epicInstallLoginReason, even without a CG-EGS-LOGIN-FAILED marker", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        // Контейнер вышел с кодом 3 (контракт `cg-egs-install` — отказ
        // входа), но строка маркера в лог почему-то не попала: решает код
        // выхода, не текст.
        h.fake.state.running = false;
        h.fake.state.exitCode = 3;
        yield* h.tick("2 seconds");
        expect(yield* awaitReports(h, 1)).toEqual([
          failed(epicInstallLoginReason),
        ]);
      }),
    ));

  it("installer exiting with a non-3/0 code fails with the generic installer reason", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        h.fake.state.running = false;
        h.fake.state.exitCode = 1;
        yield* h.tick("2 seconds");
        expect(yield* awaitReports(h, 1)).toEqual([
          failed(installReasons.egsFailed),
        ]);
      }),
    ));

  it("installer exiting 0 without a Done marker fails with the generic installer reason", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        h.fake.state.running = false;
        h.fake.state.exitCode = 0;
        yield* h.tick("2 seconds");
        expect(yield* awaitReports(h, 1)).toEqual([
          failed(installReasons.egsFailed),
        ]);
      }),
    ));

  it("exchange code never appears in agent logs", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          h.fake.state.log = "CG-EGS-DONE version=1.0.3 size=10\n";
          h.fake.state.running = false;
          const scratchApp = join(
            h.fake.state.installScratch,
            "egs-j1",
            "Hazelnut",
          );
          mkdirSync(scratchApp, { recursive: true });
          yield* h.tick("2 seconds");
          expect(logs.some((line) => line.text.includes("EXCH-SECRET"))).toBe(
            false,
          );
          for (const call of h.fake.state.calls)
            expect(call).not.toContain("EXCH-SECRET");
        }),
      { logs },
    );
  });

  it("exchange code never appears in agent logs, even when the install fails", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          h.fake.state.running = false;
          h.fake.state.exitCode = 1;
          yield* h.tick("2 seconds");
          expect(yield* awaitReports(h, 1)).toEqual([
            failed(installReasons.egsFailed),
          ]);
          expect(logs.some((line) => line.text.includes("EXCH-SECRET"))).toBe(
            false,
          );
          for (const call of h.fake.state.calls)
            expect(call).not.toContain("EXCH-SECRET");
        }),
      { logs },
    );
  });
});

describe("Installer install (EGS) — shared library", () => {
  it("egs shared install publishes egs dir with GE prefix", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install({ ...install, shared: { runtimes: [] } });
          yield* h.tick("0 seconds");
          const scratchApp = join(
            h.fake.state.installScratch,
            "egs-j1",
            "Hazelnut",
          );
          mkdirSync(scratchApp, { recursive: true });
          writeFileSync(join(scratchApp, "game.bin"), "game");
          h.fake.state.log = "CG-EGS-DONE version=1.0.3 size=104857600\n";
          h.fake.state.running = false;
          yield* h.tick("2 seconds");
          const appJson = JSON.stringify({
            appId: 42,
            appName: "Hazelnut",
            version: "1.0.3",
          });
          const versionBytes =
            "game".length + appJson.length + `${EGS_PROTON_BUILD}\n`.length;
          expect(yield* awaitReports(h, 1)).toEqual([
            { _tag: "InstallNeedsSpace", jobId: "j1", sizeBytes: versionBytes },
          ]);
          expect(tree(h.fake.state.shared)).toEqual([".cg-library="]);
          yield* h.installer.publish("j1");
          expect(yield* awaitReports(h, 1)).toEqual([
            {
              _tag: "InstallFinished",
              jobId: "j1",
              sizeBytes: versionBytes,
              buildId: "1.0.3",
              shared: {
                path: "games/42/1.0.3",
                prefix: {
                  path: "games/42/1.0.3/prefix",
                  protonBuild: EGS_PROTON_BUILD,
                },
                runtimes: [],
              },
            },
          ]);
          expect(tree(join(h.fake.state.shared, "games/42/1.0.3"))).toEqual([
            "prefix/",
            "prefix/compatdata/",
            "prefix/compatdata/42/",
            `prefix/compatdata/42/cg-template=${EGS_PROTON_BUILD}\n`,
            "steamapps/",
            "steamapps/egs/",
            "steamapps/egs/Hazelnut/",
            "steamapps/egs/Hazelnut/.cg-egs/",
            `steamapps/egs/Hazelnut/.cg-egs/app.json=${appJson}`,
            "steamapps/egs/Hazelnut/game.bin=game",
          ]);
          // Локальные копии игры и шаблона убраны.
          const config = testConfig({ libraryDir: h.fake.state.library });
          expect(existsSync(egsGameDir(config, "Hazelnut"))).toBe(false);
          expect(
            existsSync(
              join(h.fake.state.library, "steamapps", "compatdata", "42"),
            ),
          ).toBe(false);
          expect(h.installer.running()).toEqual([]);
        }),
      {
        shared: true,
        templates: (appId, fake) =>
          Effect.sync(() => {
            const dir = join(
              fake.state.library,
              "steamapps",
              "compatdata",
              String(appId),
            );
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, "cg-template"), `${EGS_PROTON_BUILD}\n`);
            return "built" as const;
          }),
      },
    ));
});

describe("Installer install (EGS) — update", () => {
  const updateInstall: InstallGame = {
    ...install,
    jobId: "j2",
    egs: {
      appName: "Hazelnut",
      exchangeCode: Redacted.make("EXCH-SECRET"),
      update: true,
    },
  };

  const seedInstalled = (h: Harness) => {
    const config = testConfig({ libraryDir: h.fake.state.library });
    const dir = egsGameDir(config, "Hazelnut");
    mkdirSync(join(dir, ".cg-egs"), { recursive: true });
    writeFileSync(
      join(dir, ".cg-egs", "app.json"),
      JSON.stringify({ appId: 42, appName: "Hazelnut", version: "1.0.0" }),
    );
    writeFileSync(join(dir, "game.bin"), "game-v1");
    return dir;
  };

  it("rejects an update when the game isn't installed, before touching Docker", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(updateInstall);
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([
          failed(installReasons.egsGameMissing, "j2"),
        ]);
        expect(h.fake.state.calls).toEqual([]);
      }),
    ));

  it("rewrites app.json with the new version in place; no rename, no scratch dir", () =>
    run((h) =>
      Effect.gen(function* () {
        const dir = seedInstalled(h);
        yield* h.installer.install(updateInstall);
        yield* h.tick("0 seconds");
        h.fake.state.log = "CG-EGS-DONE version=1.0.3 size=104857600\n";
        h.fake.state.running = false;
        yield* h.tick("2 seconds");
        expect(yield* awaitReports(h, 1)).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j2",
            sizeBytes: 104857600,
            buildId: "1.0.3",
          },
        ]);
        const appFile = JSON.parse(
          readFileSync(join(dir, ".cg-egs", "app.json"), "utf8"),
        );
        expect(appFile).toEqual({
          appId: 42,
          appName: "Hazelnut",
          version: "1.0.3",
        });
        // Игра не переносилась — тот же каталог, то же содержимое.
        expect(readFileSync(join(dir, "game.bin"), "utf8")).toBe("game-v1");
        expect(existsSync(join(h.fake.state.installScratch, "egs-j2"))).toBe(
          false,
        );
      }),
    ));

  it("a failed update leaves the existing game dir and its app.json untouched", () =>
    run((h) =>
      Effect.gen(function* () {
        const dir = seedInstalled(h);
        yield* h.installer.install(updateInstall);
        yield* h.tick("0 seconds");
        h.fake.state.running = false;
        h.fake.state.exitCode = 1;
        yield* h.tick("2 seconds");
        expect(yield* awaitReports(h, 1)).toEqual([
          failed(installReasons.egsFailed, "j2"),
        ]);
        expect(readFileSync(join(dir, "game.bin"), "utf8")).toBe("game-v1");
        const appFile = JSON.parse(
          readFileSync(join(dir, ".cg-egs", "app.json"), "utf8"),
        );
        expect(appFile).toEqual({
          appId: 42,
          appName: "Hazelnut",
          version: "1.0.0",
        });
      }),
    ));
});

describe("Installer DeleteGame (EGS)", () => {
  const seedEgsGame = (fake: Fake, appId: number, appName: string) => {
    const dir = egsGameDir(
      testConfig({ libraryDir: fake.state.library }),
      appName,
    );
    mkdirSync(join(dir, ".cg-egs"), { recursive: true });
    writeFileSync(
      join(dir, ".cg-egs", "app.json"),
      JSON.stringify({ appId, appName, version: "1.0.0" }),
    );
    writeFileSync(join(dir, "game.bin"), "game");
    return dir;
  };

  it("removes the EGS game dir and template; a missing game reports GameDeleted", () =>
    run((h) =>
      Effect.gen(function* () {
        const dir = seedEgsGame(h.fake, 42, "Hazelnut");
        const compat = join(
          h.fake.state.library,
          "steamapps",
          "compatdata",
          "42",
        );
        mkdirSync(compat, { recursive: true });
        writeFileSync(join(compat, "pfx.marker"), "x");
        yield* h.installer.deleteGame(42);
        expect(yield* awaitReports(h, 1)).toEqual([
          { _tag: "GameDeleted", appId: 42 },
        ]);
        expect(existsSync(dir)).toBe(false);
        expect(existsSync(compat)).toBe(false);
        // Игры уже нет — идемпотентно.
        yield* h.installer.deleteGame(42);
        expect(yield* awaitReports(h, 1)).toEqual([
          { _tag: "GameDeleted", appId: 42 },
        ]);
      }),
    ));
});
