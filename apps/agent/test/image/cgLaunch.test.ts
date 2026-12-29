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
    `#!/bin/bash\necho "$*" >> "${join(dir, "steam.log")}"\necho "\${STEAM_RUNTIME_STEAMRT:-stock}" >> "${join(dir, "runtime.log")}"\necho "\${WAYLAND_DISPLAY-unset} $XDG_SESSION_TYPE $GDK_BACKEND $DISPLAY" >> "${join(dir, "display.log")}"\n`,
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
      // Фейковый Steam выходит сразу: без метки закрытия это выглядит падением.
      CG_STEAM_STOPPING: dir,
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

  it("keeps Steam games on X11, where the session looks for their windows", () => {
    launch({
      CG_APP_ID: "294100",
      WAYLAND_DISPLAY: "wayland-0",
      XDG_SESSION_TYPE: "wayland",
      GDK_BACKEND: "wayland,x11",
      DISPLAY: ":1",
    });
    expect(readFileSync(join(dir, "display.log"), "utf8").trim()).toBe(
      "unset x11 x11 :1",
    );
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

  it("fits the redistributables before Steam starts, but not for an install", () => {
    const fit = join(dir, "cg-redist-fit");
    writeFileSync(
      fit,
      `#!/bin/bash\necho "fit $1" >> "${join(dir, "steam.log")}"\nexit 1\n`,
    );
    chmodSync(fit, 0o755);
    launch({ CG_APP_ID: "1794680", CG_REDIST_FIT: fit });
    launch({
      CG_MODE: "install",
      CG_REDIST_FIT: fit,
      CG_LAUNCH_LOCK: join(dir, "second"),
    });
    expect(steamRuns()).toEqual([
      `fit ${join(dir, ".local/share/Steam")}`,
      "-silent -applaunch 1794680",
      "-silent",
    ]);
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
        CG_STEAM_STOPPING: dir,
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

  describe("Steam that dies before the game starts", () => {
    const crash = { CG_APP_ID: "105600", CG_STEAM_STOPPING: "/nonexistent" };
    const run = "-silent -applaunch 105600";

    it("is started again, but not forever", () => {
      launch(crash);
      expect(steamRuns()).toEqual([run, run, run, run]);
    });

    it("is not started again when the session closes it", () => {
      launch({ ...crash, CG_STEAM_STOPPING: dir });
      expect(steamRuns()).toEqual([run]);
    });

    it("is not started again once the game process was created", () => {
      const logs = join(dir, ".local/share/Steam/logs");
      mkdirSync(logs, { recursive: true });
      writeFileSync(
        join(logs, "console_log.txt"),
        `[t] GameAction [AppID 105600, ActionID 1] : LaunchApp changed task to CreatingProcess with ""\n`,
      );
      launch(crash);
      expect(steamRuns()).toEqual([run]);
    });
  });

  describe("Steam that stops working during an install", () => {
    const logs = () => join(dir, ".local/share/Steam/logs");
    const LOGON = "[t] [Logged On, 4, 7] [U:1:1] processing complete";
    const QUEUED = "[t] AppID 220 state changed : Update Required,";

    /**
     * `runs` — что клиент пишет в журналы в каждом запуске. Доживший до конца закрыт агентом
     * (метка), `crash` — выходит сразу и без метки.
     */
    const installs = (
      runs: ReadonlyArray<{ connection?: string; content?: string }>,
      crash = false,
    ) => {
      const client = join(dir, ".local/share/Steam/steamrt64/steam");
      const stopping = join(dir, "stopping");
      mkdirSync(logs(), { recursive: true });
      mkdirSync(join(client, ".."), { recursive: true });
      const writes = runs.map(
        ({ connection = "", content = "" }, index) =>
          `if [ "$n" -eq ${index + 1} ]; then echo '${connection}' >> "${logs()}/connection_log.txt"; echo '${content}' >> "${logs()}/content_log.txt"; fi`,
      );
      writeFileSync(
        client,
        `#!/bin/bash
echo "$*" >> "${join(dir, "steam.log")}"
n=$(grep -c . "${join(dir, "steam.log")}")
${writes.join("\n")}
${crash ? "exit 1" : `for ((i = 0; i < 50; i++)); do sleep 0.05; done; : > "${stopping}"`}
`,
      );
      writeFileSync(
        join(dir, "bin/steam"),
        `#!/bin/bash\n"${client}" "$@"\nexit 0\n`,
      );
      for (const path of [client, join(dir, "bin/steam")])
        chmodSync(path, 0o755);
      launch({ CG_MODE: "install", CG_STEAM_STOPPING: stopping });
      return steamRuns();
    };

    it("is started again when it exits, but not forever", () => {
      expect(installs([], true)).toEqual(Array(4).fill("-silent"));
    });

    it("is started again when it stays silent after the logon", () => {
      expect(
        installs([
          { connection: LOGON },
          { connection: LOGON, content: QUEUED },
        ]),
      ).toEqual(["-silent", "-silent"]);
    });

    it("is left alone once it queued the apps", () => {
      expect(installs([{ connection: LOGON, content: QUEUED }])).toEqual([
        "-silent",
      ]);
    });

    it("is left alone until it logs on", () => {
      expect(installs([])).toEqual(["-silent"]);
    });

    it("does not count lines logged before this start", () => {
      mkdirSync(logs(), { recursive: true });
      writeFileSync(join(logs(), "connection_log.txt"), `${LOGON}\n`);
      expect(installs([])).toEqual(["-silent"]);
    });
  });

  describe("a launch Steam lost after an update", () => {
    const APP = "2379780";
    const steamDir = () => join(dir, ".local/share/Steam");
    const action = (task: string) =>
      `[t] GameAction [AppID ${APP}, ActionID 1] : LaunchApp changed task to ${task} with ""\n`;
    const FINISHED = `[t] AppID ${APP} scheduler finished : removed from schedule (result Suspended, state 0xc) \n`;
    const QUEUED = `[t] AppID ${APP} scheduler update : Priority First, not played for 1 seconds\n`;

    /** Steam живёт `aliveSec`; повторный запуск идёт мимо обёртки, прямо в клиент. */
    const watch = (
      logs: {
        console: string;
        content?: string;
        cloud?: string;
      },
      steam = "sleep 1",
      client = `echo "again $*" >> "${join(dir, "steam.log")}"`,
      env: Record<string, string> = {},
    ) => {
      mkdirSync(join(steamDir(), "logs"), { recursive: true });
      mkdirSync(join(steamDir(), "ubuntu12_32"), { recursive: true });
      writeFileSync(join(steamDir(), "logs/console_log.txt"), logs.console);
      writeFileSync(
        join(steamDir(), "logs/content_log.txt"),
        logs.content ?? "",
      );
      writeFileSync(join(steamDir(), "logs/cloud_log.txt"), logs.cloud ?? "");
      for (const [path, body] of [
        [join(dir, "bin/steam"), steam],
        [join(steamDir(), "ubuntu12_32/steam"), client],
      ] as const) {
        writeFileSync(path, `#!/bin/bash\n${body}\n`);
        chmodSync(path, 0o755);
      }
      expect(launch({ CG_APP_ID: APP, ...env }).exitCode).toBe(0);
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

    // Запуск отменяет фоновую сверку сохранений и получает её ошибку, хотя свои скачал.
    const SYNC_FAILED =
      action("RunningInstallScript") +
      action("SynchronizingCloud") +
      `[t] GameAction [AppID ${APP}, ActionID 1] : LaunchApp waiting for user response to SynchronizingCloud "syncfailed"\n`;
    const cloud = (line: string, app = APP) => `[t] [AppID ${app}] ${line}\n`;
    const SYNCING =
      cloud("Starting sync (eval,)") +
      cloud("Job Canceled") +
      cloud("Starting sync (AC Launch,down,)");
    const SYNCED = cloud("Successfully synced to ChangeNumber 0");

    /**
     * Окно «Unable to Sync»: пока оно открыто, Steam пропускает повторную команду.
     * `onSecondKey` — что делает второе нажатие: первое уходит до появления окна.
     */
    const dialog = (onSecondKey: string) => {
      const closed = join(dir, "closed");
      const log = join(steamDir(), "logs/console_log.txt");
      const started = `printf '%s' '${action("CreatingProcess")}' >> "${log}"`;
      const write = (path: string, body: string) => {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, `#!/bin/bash\n${body}\n`);
        chmodSync(path, 0o755);
      };
      write(
        join(dir, "bin/xdotool"),
        `echo "$*" >> "${join(dir, "keys.log")}"
[ "$(wc -l < "${join(dir, "keys.log")}")" -eq 2 ] || exit 0
${onSecondKey === "Cancel" ? `touch "${closed}"` : started}`,
      );
      return `echo "again $*" >> "${join(dir, "steam.log")}"; [ ! -e "${closed}" ] || ${started}`;
    };
    const keys = () =>
      readFileSync(join(dir, "keys.log"), "utf8").split("\n").filter(Boolean);

    it("is sent again after closing the refusal, once the cloud saves are here", () => {
      const runs = watch(
        { console: SYNC_FAILED, cloud: SYNCING + SYNCED },
        "sleep 2",
        dialog("Cancel"),
      );
      expect(keys()).toHaveLength(2);
      expect(runs).toEqual(Array(2).fill(`again -applaunch ${APP}`));
    });

    it("is not sent again when the refusal was answered with «Play anyway»", () => {
      const runs = watch(
        { console: SYNC_FAILED, cloud: SYNCING + SYNCED },
        "sleep 2",
        dialog("Play anyway"),
      );
      expect(keys()).toHaveLength(2);
      expect(runs).toEqual([`again -applaunch ${APP}`]);
    });

    it("is left to the player while the cloud saves are not here", () => {
      for (const [index, log] of [
        SYNCING,
        SYNCED + SYNCING,
        SYNCING + cloud("Successfully synced to ChangeNumber 7", "570"),
      ].entries()) {
        rmSync(join(dir, "lock"), { recursive: true, force: true });
        expect([index, watch({ console: SYNC_FAILED, cloud: log })]).toEqual([
          index,
          [],
        ]);
      }
    });

    /** Steam, который закрывается по `-shutdown`; `onRun` — что он пишет в журналы. */
    const restartable = (onRun: string): [string, string] => [
      `echo $$ > "${join(dir, "steam.pid")}"
echo "start" >> "${join(dir, "steam.log")}"
trap 'exit 0' TERM
${onRun}
sleep 5 >/dev/null 2>&1 & wait`,
      `echo "$*" >> "${join(dir, "steam.log")}"
[ "$1" != "-shutdown" ] || kill "$(cat "${join(dir, "steam.pid")}")"`,
    ];
    const alive = { CG_STEAM_STOPPING: "/nonexistent" };
    const TIMEOUT =
      SYNCING +
      cloud("Download complete, result Timeout") +
      cloud("Starting sync (down,)") +
      cloud("Download complete, result Timeout");
    const refuse = () => {
      const refused = join(dir, "refused");
      const timeout = join(dir, "timeout");
      writeFileSync(refused, SYNC_FAILED);
      writeFileSync(timeout, TIMEOUT);
      return `cat "${refused}" >> "${join(steamDir(), "logs/console_log.txt")}"
cat "${timeout}" >> "${join(steamDir(), "logs/cloud_log.txt")}"`;
    };

    it("restarts Steam to finish a cloud download that timed out", () => {
      const secondRun = `[ "$(grep -c start "${join(dir, "steam.log")}")" -eq 1 ] || { sleep 0.5; printf '%s' '${action("CreatingProcess")}' >> "${join(steamDir(), "logs/console_log.txt")}"; sleep 0.5; exit; }`;
      const [steam, client] = restartable(`${secondRun}\n${refuse()}`);
      expect(watch({ console: "" }, steam, client, alive)).toEqual([
        "start",
        "-shutdown",
        "start",
      ]);
    });

    it("gives up restarting for the cloud after three times", () => {
      const [steam, client] = restartable(refuse());
      const runs = watch({ console: "" }, steam, client, alive);
      expect(runs.filter((run) => run === "start")).toHaveLength(4);
      expect(runs.filter((run) => run === "-shutdown")).toHaveLength(3);
    });

    // Согласие игрока журнал не отмечает: видна только запись в localconfig.vdf.
    describe("at the licence question", () => {
      const ASKED = `${action("ShowEula")}[t] GameAction [AppID ${APP}, ActionID 1] : LaunchApp waiting for user response to ShowEula ""\n`;
      const mark = (version: number, app = APP) =>
        `"${app}_eula_0"\t\t"${version}"\n`;
      const config = () => {
        const path = join(steamDir(), "userdata/1/config");
        mkdirSync(path, { recursive: true });
        return join(path, "localconfig.vdf");
      };
      const accept = (line: string) =>
        `sleep 0.4; printf '%s' '${line}' >> "${config()}"; sleep 1`;

      it("is sent again once the player accepted", () => {
        writeFileSync(config(), mark(3, "570"));
        expect(watch({ console: ASKED }, accept(mark(1)))).toEqual([
          `again -applaunch ${APP}`,
        ]);
      });

      it("is sent again when a newer licence replaced an accepted one", () => {
        writeFileSync(config(), mark(1));
        expect(
          watch(
            { console: ASKED },
            `sleep 0.4; printf '%s' '${mark(2)}' > "${config()}"; sleep 1`,
          ),
        ).toEqual([`again -applaunch ${APP}`]);
      });

      it("is left alone while the player reads it", () => {
        writeFileSync(config(), mark(1));
        expect(watch({ console: ASKED }, accept(mark(5, "570")))).toEqual([]);
      });

      it("is left alone when Steam goes on by itself", () => {
        writeFileSync(config(), "");
        const log = join(steamDir(), "logs/console_log.txt");
        expect(
          watch(
            { console: ASKED },
            `sleep 0.4; printf '%s' '${mark(1)}' >> "${config()}"; printf '%s' '${action("CreatingProcess")}' >> "${log}"; sleep 1`,
          ),
        ).toEqual([]);
      });
    });

    it("is watched until the game process starts", () => {
      const consoleLog = join(steamDir(), "logs/console_log.txt");
      const later = join(dir, "later");
      writeFileSync(later, SYNC_FAILED);
      watch(
        { console: action("RunningInstallScript"), cloud: SYNCING + SYNCED },
        `sleep 0.4; cp "${later}" "${consoleLog}"; sleep 2`,
        dialog("Cancel"),
      );
      expect(keys()).toHaveLength(2);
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
