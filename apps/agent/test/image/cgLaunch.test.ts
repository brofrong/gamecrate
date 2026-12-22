import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Скрипт образа сессии: его запускает автостарт labwc в контейнере
 * (/etc/xdg/labwc/autostart).
 */
const script = join(import.meta.dir, "../../../../images/session/cg-launch");

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-launch-"));
  mkdirSync(join(dir, "bin"));
  // Фейковый steam: дописывает свои аргументы в файл.
  writeFileSync(
    join(dir, "bin", "steam"),
    `#!/bin/bash\necho "$*" >> "${join(dir, "steam.log")}"\necho "\${STEAM_RUNTIME_STEAMRT:-stock}" >> "${join(dir, "runtime.log")}"\n`,
  );
  chmodSync(join(dir, "bin", "steam"), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const launch = (env: Record<string, string>) =>
  Bun.spawnSync(["bash", script], {
    env: {
      PATH: `${join(dir, "bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      CG_LAUNCH_LOCK: join(dir, "lock"),
      CG_WATCH_SEC: "0.05",
      HOME: dir,
      ...env,
    },
  });

const steamRuns = () =>
  existsSync(join(dir, "steam.log"))
    ? readFileSync(join(dir, "steam.log"), "utf8").split("\n").filter(Boolean)
    : [];

describe("cg-launch", () => {
  it("launches the game once per container", () => {
    expect(launch({ CG_APP_ID: "1794680" }).exitCode).toBe(0);
    expect(launch({ CG_APP_ID: "1794680" }).exitCode).toBe(0);
    expect(steamRuns()).toEqual(["-silent -applaunch 1794680"]);
  });

  it("install mode starts Steam without launching a game, once", () => {
    expect(launch({ CG_MODE: "install", CG_APP_ID: "" }).exitCode).toBe(0);
    expect(launch({ CG_MODE: "install" }).exitCode).toBe(0);
    expect(steamRuns()).toEqual(["-silent"]);
  });

  it("empty or non-numeric CG_APP_ID outside install mode does not start Steam", () => {
    expect(launch({}).exitCode).toBe(0);
    expect(launch({ CG_APP_ID: "1; rm -rf /" }).exitCode).toBe(1);
    expect(steamRuns()).toEqual([]);
  });

  it("CG_GAME runs the game through cg-game-exit, not steam", () => {
    mkdirSync(join(dir, "game"), { recursive: true });
    const gamePath = join(dir, "game", "run");
    writeFileSync(gamePath, "#!/bin/bash\n");
    chmodSync(gamePath, 0o755);

    // Фейковая обёртка: дописывает свой argv в файл вместо настоящего запуска игры.
    const wrapperLog = join(dir, "game-exit.log");
    const wrapper = join(dir, "cg-game-exit");
    writeFileSync(wrapper, `#!/bin/bash\necho "$*" >> "${wrapperLog}"\n`);
    chmodSync(wrapper, 0o755);

    const result = launch({ CG_GAME: gamePath, CG_GAME_EXIT: wrapper });

    expect(result.exitCode).toBe(0);
    expect(readFileSync(wrapperLog, "utf8").trim()).toBe(gamePath);
    expect(steamRuns()).toEqual([]);
  });

  it("replaces the entry point of the Proton runtimes once, keeping the stock one", () => {
    const runtime = join(
      dir,
      ".local/share/Steam/steamapps/common/SteamLinuxRuntime_4",
    );
    const entry = join(runtime, "_v2-entry-point");
    const ours = join(dir, "cg-proton-entry");
    mkdirSync(runtime, { recursive: true });
    writeFileSync(entry, "stock");
    writeFileSync(ours, "ours");
    const env = { CG_APP_ID: "1794680", CG_PROTON_ENTRY: ours };
    launch({ ...env, CG_PROTON_ENTRY: join(dir, "missing") });
    expect(readFileSync(entry, "utf8")).toBe("stock");
    for (const lock of ["second", "third"])
      launch({ ...env, CG_LAUNCH_LOCK: join(dir, lock) });

    expect(readFileSync(entry, "utf8")).toBe("ours");
    expect(readFileSync(`${entry}.stock`, "utf8")).toBe("stock");
  });

  it("waits for the home gate before starting Steam", async () => {
    const gate = join(dir, "gate");
    const child = Bun.spawn(["bash", script], {
      env: {
        PATH: `${join(dir, "bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        CG_LAUNCH_LOCK: join(dir, "lock"),
        CG_APP_ID: "1794680",
        CG_HOME_GATE: gate,
        CG_WATCH_SEC: "0.05",
        HOME: dir,
      },
      stderr: "ignore",
    });
    await Bun.sleep(300);
    expect(child.exitCode).toBeNull();
    expect(steamRuns()).toEqual([]);
    writeFileSync(gate, "");
    expect(await child.exited).toBe(0);
    expect(steamRuns()).toEqual(["-silent -applaunch 1794680"]);
  });

  it("uses the fast webhelper runtime only when the stock one is unpacked", () => {
    const executable = (path: string) => {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "#!/bin/bash\n");
      chmodSync(path, 0o755);
    };
    const steamrt = join(dir, "steamrt");
    executable(join(steamrt, "_v2-entry-point"));
    const env = { CG_APP_ID: "1794680", CG_STEAMRT: steamrt, HOME: dir };

    launch({ ...env, CG_LAUNCH_LOCK: join(dir, "lock1") });
    executable(
      join(
        dir,
        ".local/share/Steam/steamrt64/pv-runtime/steam-runtime-steamrt/_v2-entry-point",
      ),
    );
    launch({ ...env, CG_LAUNCH_LOCK: join(dir, "lock2") });
    launch({
      ...env,
      CG_MODE: "install",
      CG_LAUNCH_LOCK: join(dir, "lock3"),
    });

    expect(readFileSync(join(dir, "runtime.log"), "utf8")).toBe(
      `stock\n${steamrt}\nstock\n`,
    );
  });

  describe("a launch Steam lost after an update", () => {
    const APP = "2379780";
    const steamDir = () => join(dir, ".local/share/Steam");
    const action = (task: string) =>
      `[t] GameAction [AppID ${APP}, ActionID 1] : LaunchApp changed task to ${task} with ""\n`;
    const FINISHED = `[t] AppID ${APP} scheduler finished : removed from schedule (result Suspended, state 0xc) \n`;
    const QUEUED = `[t] AppID ${APP} scheduler update : Priority First, not played for 1 seconds\n`;

    /** Steam живёт `aliveSec`; повторный запуск идёт мимо обёртки, прямо в клиент. */
    const watch = (logs: { console: string; content: string }) => {
      mkdirSync(join(steamDir(), "logs"), { recursive: true });
      mkdirSync(join(steamDir(), "ubuntu12_32"), { recursive: true });
      writeFileSync(join(steamDir(), "logs/console_log.txt"), logs.console);
      writeFileSync(join(steamDir(), "logs/content_log.txt"), logs.content);
      for (const [path, body] of [
        [join(dir, "bin/steam"), "sleep 1"],
        [
          join(steamDir(), "ubuntu12_32/steam"),
          `echo "again $*" >> "${join(dir, "steam.log")}"`,
        ],
      ] as const) {
        writeFileSync(path, `#!/bin/bash\n${body}\n`);
        chmodSync(path, 0o755);
      }
      expect(launch({ CG_APP_ID: APP }).exitCode).toBe(0);
      return steamRuns();
    };

    it("is sent again once", () => {
      expect(
        watch({
          console: action("DownloadingDepots"),
          content: QUEUED + FINISHED,
        }),
      ).toEqual([`again -applaunch ${APP}`]);
    });

    it("is left alone while Steam still downloads", () => {
      expect(
        watch({ console: action("DownloadingDepots"), content: QUEUED }),
      ).toEqual([]);
    });

    it("is left alone once it moved on", () => {
      expect(
        watch({
          console: action("DownloadingDepots") + action("CreatingProcess"),
          content: QUEUED + FINISHED,
        }),
      ).toEqual([]);
    });
  });

  it("CG_GAME that is not executable exits 1", () => {
    mkdirSync(join(dir, "game"), { recursive: true });
    const gamePath = join(dir, "game", "run");
    writeFileSync(gamePath, "#!/bin/bash\n");
    // без chmod +x

    expect(launch({ CG_GAME: gamePath }).exitCode).toBe(1);
    expect(steamRuns()).toEqual([]);
  });
});
