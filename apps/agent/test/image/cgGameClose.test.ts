import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Скрипт образа: агент зовёт его `docker exec`, чтобы закрыть игру Steam. Дерево процессов —
 * таблица в файле (`pid ppid команда`); фейковые `ps`, `kill` и `wmctrl` читают и правят её.
 */
const script = join(
  import.meta.dir,
  "../../../../images/session/cg-game-close",
);

const APP = 1296610;
const REAPER = `/steam/ubuntu12_32/reaper SteamLaunch AppId=${APP} -- /steam/steamapps/common/SteamLinuxRuntime_4/_v2-entry-point --verb=waitforexitandrun -- /steam/steamapps/common/Proton/proton waitforexitandrun /steam/steamapps/common/1296610/Peglin.exe`;

/** Дерево живой игры Proton, снятое с сервера. */
const PROTON_TREE = [
  "558 1 /steam/ubuntu12_32/steam -srt-logger-opened -silent -applaunch 1296610",
  "560 558 /steam/ubuntu12_64/steamwebhelper",
  `1177 558 /bin/sh -c /usr/local/bin/cg-game-exit /steam/ubuntu12_32/steam-launch-wrapper -- ${REAPER}`,
  `1179 1177 /bin/bash /usr/local/bin/cg-game-exit /steam/ubuntu12_32/steam-launch-wrapper -- ${REAPER}`,
  `1180 1179 ${REAPER}`,
  "1193 1180 python3 /steam/steamapps/common/Proton - Experimental/proton waitforexitandrun /steam/steamapps/common/1296610/Peglin.exe",
  "1256 1193 c:\\windows\\system32\\steam.exe /steam/steamapps/common/1296610/Peglin.exe",
  "1259 1180 /steam/steamapps/common/Proton - Experimental/files/lib/wine/../../bin/wineserver",
  "1467 1180 C:\\windows\\system32\\explorer.exe /desktop",
  "1506 1180 \\\\?\\S:\\common\\Proton - Experimental\\files\\share\\wine/../xalia/xalia.exe",
  "1545 1180 S:\\common\\1296610\\Peglin.exe",
  "1577 1180 S:\\common\\1296610\\UnityCrashHandler64.exe --attach 340 4263936",
];

let dir: string;
const file = (name: string) => join(dir, name);
const read = (name: string) =>
  existsSync(file(name)) ? readFileSync(file(name), "utf8") : "";
const executable = (name: string, body: string) => {
  writeFileSync(file(name), body);
  chmodSync(file(name), 0o755);
};

/** `closes` — какие сигналы и крестик закрывают игру целиком. */
const setup = (options: {
  readonly tree: ReadonlyArray<string>;
  readonly windows?: ReadonlyArray<string>;
  readonly closes: ReadonlyArray<"window" | "TERM" | "KILL">;
}) => {
  writeFileSync(file("tree"), `${options.tree.join("\n")}\n`);
  writeFileSync(file("windows"), (options.windows ?? []).join("\n"));
  const exit = `grep -vE '^(11|12|13|14|15)[0-9]{2} ' "${dir}/tree" >"${dir}/tree.new"; mv "${dir}/tree.new" "${dir}/tree"`;
  const on = (kind: (typeof options.closes)[number]) =>
    options.closes.includes(kind) ? exit : ":";
  executable("ps", `#!/bin/bash\ncat "${dir}/tree"\n`);
  executable("cg-session-exec", '#!/bin/bash\nexec "$@"\n');
  executable(
    "wmctrl",
    `#!/bin/bash
if [ "$1" = -lx ]; then cat "${dir}/windows"; exit 0; fi
echo "close $2" >>"${dir}/calls"
${on("window")}
`,
  );
  executable(
    "cg-kill",
    `#!/bin/bash
echo "$*" >>"${dir}/calls"
case "$1" in -TERM) ${on("TERM")} ;; -KILL) ${on("KILL")} ;; esac
`,
  );
};

const run = () =>
  Bun.spawnSync(["bash", script, String(APP)], {
    env: {
      PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      CG_KILL: "cg-kill",
      CG_CLOSE_TICKS: "3",
    },
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-game-close-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PEGLIN_WINDOW =
  "0x05600001  0 steam_app_1296610.steam_app_1296610  host Peglin";

describe("cg-game-close", () => {
  it("closes the game window first and sends no signals when the game leaves", () => {
    setup({
      tree: PROTON_TREE,
      windows: [
        PEGLIN_WINDOW,
        "0x01c00047  0 steamwebhelper.steam  host Steam",
      ],
      closes: ["window"],
    });
    expect(run().exitCode).toBe(0);
    // Окна самого Steam не трогаем: он ещё выгружает сохранения.
    expect(read("calls")).toBe("close 0x05600001\n");
  });

  it("signals the game itself, not the Proton services around it", () => {
    setup({ tree: PROTON_TREE, windows: [PEGLIN_WINDOW], closes: ["TERM"] });
    expect(run().exitCode).toBe(0);
    expect(read("calls")).toBe("close 0x05600001\n-TERM 1545 1577\n");
  });

  it("kills a game that ignores both", () => {
    setup({ tree: PROTON_TREE, closes: ["KILL"] });
    expect(run().exitCode).toBe(0);
    expect(read("calls")).toBe("-TERM 1545 1577\n-KILL 1545 1577\n");
  });

  it("reports a game that survives everything", () => {
    setup({ tree: PROTON_TREE, closes: [] });
    expect(run().exitCode).toBe(1);
  });

  it("signals a native Linux game under the runtime wrappers", () => {
    setup({
      tree: [
        "558 1 /steam/ubuntu12_32/steam -silent",
        `1180 558 ${REAPER.replace(/ -- .*/, " -- /steam/steamapps/common/SteamLinuxRuntime_soldier/_v2-entry-point -- /steam/steamapps/common/shapez/shapez")}`,
        "1190 1180 /steam/steamapps/common/SteamLinuxRuntime_soldier/pressure-vessel/bin/pv-bwrap --args 20",
        "1191 1190 /usr/lib/pressure-vessel/from-host/bin/pv-adverb -- /steam/steamapps/common/shapez/shapez",
        "1200 1191 /steam/steamapps/common/shapez/shapez",
        "1201 1200 /steam/steamapps/common/shapez/shapez --type=renderer",
      ],
      closes: ["TERM"],
    });
    expect(run().exitCode).toBe(0);
    expect(read("calls")).toBe("-TERM 1200 1201\n");
  });

  it("does nothing when the game is not running", () => {
    setup({ tree: ["558 1 /steam/ubuntu12_32/steam -silent"], closes: [] });
    expect(run().exitCode).toBe(0);
    expect(read("calls")).toBe("");
  });

  it("does not take another game with a longer id for this one", () => {
    setup({
      tree: PROTON_TREE.map((line) =>
        line.replaceAll(`AppId=${APP}`, `AppId=${APP}7`),
      ),
      windows: [PEGLIN_WINDOW],
      closes: [],
    });
    expect(run().exitCode).toBe(0);
    expect(read("calls")).toBe("");
  });
});
