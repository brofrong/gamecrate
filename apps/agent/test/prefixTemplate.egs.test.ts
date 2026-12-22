// Шаблон префикса GE-Proton для EGS-игры: egsTemplateBuildSpec (чистая функция) и
// PrefixTemplates.ensure на фейковом dockerd — по образцу prefixTemplate.test.ts, но с каталогом
// EGS-игры (`.cg-egs/app.json`) вместо манифеста и Proton Steam.
import { describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Context, Effect, Layer, Logger, Option, References } from "effect";
import { AgentConfig, type AgentConfigValues } from "../src/config";
import {
  type ContainerInfo,
  type ContainerSpec,
  DockerClient,
  type DockerClientShape,
} from "../src/DockerClient";
import { FreeSpace } from "../src/DiskSpace";
import { STEAM_DIR, STEAMAPPS_DIR } from "../src/Overlay";
import { EGS_APP_FILE, egsGameDir } from "../src/egs/EgsGames";
import {
  EGS_PROTON_BUILD,
  egsTemplateBuildSpec,
  PrefixTemplates,
  prefixTemplatesLayer,
  type TemplateOutcome,
} from "../src/PrefixTemplate";
import { TEMPLATE_MARKER, templateDir } from "../src/prefixCache";
import { testConfig, unusedDocker } from "./fakes";

/** Искусственный appId EGS-игры (диапазон `EGS_APP_ID_MIN`–`EGS_APP_ID_MAX` из @cg/rpc). */
const APP = 1_800_000_123;
const APP_NAME = "epic-mock-game";
const GiB = 1024 * 1024 * 1024;

const write = (base: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content);
  }
};

/** Запись агента об установленной EGS-игре (`EGS_APP_FILE`). */
const egsAppRecord = (appId: number, appName: string, version: string) =>
  JSON.stringify({ appId, appName, version });

describe("egsTemplateBuildSpec", () => {
  it("egsTemplateBuildSpec runs GE-Proton with umu-0 and egs store", () => {
    const config = testConfig({
      roles: ["worker", "gamestore"],
      installScratchDir: Option.some("/raid/cloud-gaming/install-scratch"),
    });
    expect(templateDir(config, APP)).toBe(
      `/raid/cloud-gaming/library/steamapps/compatdata/${APP}`,
    );
    expect(egsTemplateBuildSpec(config, APP)).toEqual({
      name: `cg-i-pfx-${APP}-build`,
      image: "cg-session:550.163.01",
      env: {
        STEAM_COMPAT_DATA_PATH: `${STEAMAPPS_DIR}/compatdata/${APP}`,
        STEAM_COMPAT_CLIENT_INSTALL_PATH: STEAM_DIR,
        GAMEID: "umu-0",
        STORE: "egs",
        PYTHONPATH: "/home/ubuntu/.cg-pfx",
      },
      labels: { "cg.helper": "prefix-template" },
      network: "none",
      udpPorts: [],
      binds: [
        `/raid/cloud-gaming/install-scratch/pfx-${APP}/build:/home/ubuntu/.cg-build`,
        `/raid/cloud-gaming/install-scratch/pfx-${APP}/helper:/home/ubuntu/.cg-pfx:ro`,
      ],
      mounts: [
        { volume: `cg-i-pfx-${APP}-client`, target: STEAM_DIR },
        { volume: `cg-i-pfx-${APP}-apps`, target: STEAMAPPS_DIR },
      ],
      runtime: "runc",
      gpus: false,
      shmSizeBytes: 64 * 1024 * 1024,
      securityOpt: ["no-new-privileges:true"],
      tmpfs: {
        [`${STEAMAPPS_DIR}/compatdata/${APP}`]: "exec,size=2g,mode=1777",
      },
      user: "1000",
      entrypoint: [
        "bash",
        "-c",
        expect.stringContaining('cp -a "$STEAM_COMPAT_DATA_PATH/."'),
        "wrapper",
        "/opt/ge-proton/proton",
        "waitforexitandrun",
        "C:\\windows\\system32\\cmd.exe",
        "/c",
        "exit",
        "0",
      ],
    });
  });

  it("EGS_PROTON_BUILD matches ARG GE_PROTON in images/session/Dockerfile", () => {
    const dockerfile = readFileSync(
      new URL("../../../images/session/Dockerfile", import.meta.url),
      "utf8",
    );
    const match = /^ARG GE_PROTON=(\S+)/m.exec(dockerfile);
    expect(match?.[1]).toBe(EGS_PROTON_BUILD);
  });
});

/** Фейковый dockerd: помощник сборки «играет GE-Proton» в смонтированный каталог префикса. */
const makeFake = () => {
  const root = mkdtempSync(join(tmpdir(), "cg-egs-pfx-"));
  const libraryDir = join(root, "library");
  const steamapps = join(libraryDir, "steamapps");
  const installScratch = join(root, "install");
  const scratch = join(root, "scratch");
  mkdirSync(installScratch, { recursive: true });
  mkdirSync(scratch, { recursive: true });
  const state = {
    root,
    libraryDir,
    steamapps,
    installScratch,
    scratch,
    calls: [] as string[],
    dockerCalls: 0,
    created: [] as ContainerSpec[],
    apps: [] as ContainerInfo[],
    /** Код выхода помощника сборки: 3 — как у GE-Proton без клиента Steam. */
    helperExit: 3,
    /** Вывод помощника сборки (`docker logs`). */
    helperOutput: "",
    /** Что GE-Proton кладёт в префикс (относительно `compatdata/<appId>`). */
    prefix: {
      version: "GE-Proton11-17\n",
      "pfx/creation_sync_guard": "",
      "pfx/system.reg": "MachineGuid\n",
      "pfx/user.reg": "WINE REGISTRY\n",
      "pfx/drive_c/users/steamuser/Documents/.keep": "",
    } as Record<string, string>,
  };
  const record = (call: string) => {
    state.dockerCalls++;
    state.calls.push(call);
  };
  const specs = new Map<string, ContainerSpec>();
  const play = (spec: ContainerSpec) => {
    const target = "/home/ubuntu/.cg-build";
    const bind = spec.binds.find((entry) => entry.endsWith(`:${target}`));
    if (bind === undefined) throw new Error("no prefix bind");
    write(bind.slice(0, -target.length - 1), state.prefix);
  };
  const docker: DockerClientShape = {
    ...unusedDocker,
    create: (spec) =>
      Effect.sync(() => {
        record(`create ${spec.name}`);
        state.created.push(spec);
        specs.set(spec.name, spec);
        return `id-${spec.name}`;
      }),
    start: (name) => Effect.sync(() => record(`start ${name}`)),
    wait: (name) =>
      Effect.sync(() => {
        record(`wait ${name}`);
        const spec = specs.get(name);
        if (spec !== undefined && name === `cg-i-pfx-${APP}-build`) {
          play(spec);
          return state.helperExit;
        }
        return 0;
      }),
    logs: (name) =>
      Effect.sync(() => {
        record(`logs ${name}`);
        return state.helperOutput;
      }),
    remove: (name) => Effect.sync(() => record(`remove ${name}`)),
    createVolume: (volume) =>
      Effect.sync(() => record(`createVolume ${volume.name}`)),
    removeVolume: (name) => Effect.sync(() => record(`removeVolume ${name}`)),
    listByLabel: (label) =>
      Effect.sync(() => {
        record(`list ${label}`);
        return label === "cg.app" ? state.apps : [];
      }),
  };
  const disk = { freeBytes: 1024 * GiB, checked: [] as string[] };
  return { state, docker, disk };
};

type Fake = ReturnType<typeof makeFake>;

const configOf = (fake: Fake, patch: Partial<AgentConfigValues> = {}) =>
  testConfig({
    roles: ["worker", "gamestore"],
    libraryDir: fake.state.libraryDir,
    scratchDir: fake.state.scratch,
    installScratchDir: Option.some(fake.state.installScratch),
    ...patch,
  });

interface Harness {
  readonly fake: Fake;
  readonly ensure: (appId: number) => Effect.Effect<TemplateOutcome>;
}

const run = (
  body: (h: Harness) => Effect.Effect<void, unknown>,
  options: {
    readonly setup?: (fake: Fake) => void;
    readonly config?: Partial<AgentConfigValues>;
    readonly logs?: Array<string>;
  } = {},
) => {
  const fake = makeFake();
  options.setup?.(fake);
  const program = Effect.gen(function* () {
    const context = yield* Layer.build(
      prefixTemplatesLayer.pipe(
        Layer.provide(Layer.succeed(DockerClient, fake.docker)),
        Layer.provide(
          Layer.succeed(AgentConfig, configOf(fake, options.config)),
        ),
      ),
    );
    const templates = Context.get(context, PrefixTemplates);
    yield* body({ fake, ensure: templates.ensure });
  });
  const logs = options.logs;
  return Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provideService(FreeSpace, (dir) =>
        Effect.sync(() => {
          fake.disk.checked.push(dir);
          return fake.disk.freeBytes;
        }),
      ),
      (effect) =>
        logs === undefined
          ? Effect.provideService(effect, References.MinimumLogLevel, "None")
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
          rmSync(fake.state.root, { recursive: true, force: true }),
        ),
      ),
    ),
  );
};

const target = (fake: Fake) =>
  join(fake.state.steamapps, "compatdata", String(APP));

describe("PrefixTemplates.ensure for an EGS game", () => {
  it("ensure for an egs appId without the game is skipped", () => {
    const logs: Array<string> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          expect(yield* h.ensure(APP)).toBe("skipped");
          expect(existsSync(target(h.fake))).toBe(false);
          // Игры нет в библиотеке — до Docker проверка не дошла.
          expect(h.fake.state.dockerCalls).toBe(0);
          expect(
            logs.some(
              (line) =>
                line.includes("Prefix template skipped") &&
                line.includes("app is not in the library"),
            ),
          ).toBe(true);
        }),
      { logs },
    );
  });

  it("ensure builds once and marks template with GE-Proton build", () => {
    const logs: Array<string> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          expect(yield* h.ensure(APP)).toBe("built");
          const dir = target(h.fake);
          expect(readFileSync(join(dir, TEMPLATE_MARKER), "utf8")).toBe(
            `${EGS_PROTON_BUILD}\n`,
          );
          for (const path of [
            "version",
            "pfx/creation_sync_guard",
            "pfx/user.reg",
          ])
            expect(existsSync(join(dir, path))).toBe(true);
          // Дать фоновому финализатору `ensure` снять запись из `inFlight`
          // (иначе второй вызов получит кэшированный результат первого, как
          // в prefixTemplate.test.ts "ensure is single-flight per app").
          for (let i = 0; i < 50; i++) yield* Effect.yieldNow;
          // Второй раз шаблон уже свежий — ни одного обращения к Docker.
          h.fake.state.dockerCalls = 0;
          expect(yield* h.ensure(APP)).toBe("fresh");
          expect(h.fake.state.dockerCalls).toBe(0);
          expect(
            logs.some(
              (line) =>
                line.includes("Prefix template built") &&
                line.includes(EGS_PROTON_BUILD),
            ),
          ).toBe(true);
        }),
      {
        logs,
        setup: (fake) =>
          write(
            egsGameDir(
              { libraryDir: fake.state.libraryDir } as AgentConfigValues,
              APP_NAME,
            ),
            {
              [EGS_APP_FILE]: egsAppRecord(APP, APP_NAME, "1.0.0"),
            },
          ),
      },
    );
  });
  it("failed build logs the tail of the helper output", () => {
    const logs: Array<string> = [];
    const lines = Array.from({ length: 80 }, (_, i) => `noise ${i}`);
    lines.push("protonfixes ERROR: umu database unreachable");
    return run(
      (h) =>
        Effect.gen(function* () {
          expect(yield* h.ensure(APP)).toBe("failed");
          const line = logs.find((l) => l.includes("Helper container failed"));
          expect(line).toBeDefined();
          expect(line).toContain(`cg-i-pfx-${APP}-build`);
          expect(line).toContain("umu database unreachable");
          // Только хвост: начало длинного вывода не попадает в лог.
          expect(line).not.toContain("noise 0\\n");
          expect(line).toContain("noise 79");
          // Помощника читают до удаления.
          const calls = h.fake.state.calls;
          expect(calls.indexOf(`logs cg-i-pfx-${APP}-build`)).toBeLessThan(
            calls.lastIndexOf(`remove cg-i-pfx-${APP}-build`),
          );
        }),
      {
        logs,
        setup: (fake) => {
          fake.state.helperExit = 1;
          fake.state.helperOutput = `${lines.join("\n")}\n`;
          write(
            egsGameDir(
              { libraryDir: fake.state.libraryDir } as AgentConfigValues,
              APP_NAME,
            ),
            {
              [EGS_APP_FILE]: egsAppRecord(APP, APP_NAME, "1.0.0"),
            },
          );
        },
      },
    );
  });
});
