import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Скрипт образа сессии. Фейки `xprop`/`xwininfo`/`xdotool` читают окна из файлов `${FAKE}/<id>.*`
// и, как настоящие, без нужного DISPLAY ничего не находят: его скрипт обязан взять из environ.
const script = join(
  import.meta.dir,
  "../../../../images/session/cg-session-windows",
);

let dir: string;
let fake: string;

const executable = (name: string, body: string) => {
  const path = join(dir, "bin", name);
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
};

type FakeWindow = {
  id: number;
  title: string;
  wmClass?: string;
  size?: number;
  shown?: boolean;
};

/** Порядок — как у `_NET_CLIENT_LIST` labwc: новые окна первыми. */
const setWindows = (windows: ReadonlyArray<FakeWindow>, active?: number) => {
  writeFileSync(
    join(fake, "list"),
    `_NET_CLIENT_LIST(WINDOW): window id # ${windows
      .map(({ id }) => `0x${id.toString(16)}`)
      .join(", ")}\n`,
  );
  for (const {
    id,
    title,
    wmClass = "game",
    size = 800,
    shown = true,
  } of windows) {
    writeFileSync(join(fake, `${id}.title`), title);
    writeFileSync(
      join(fake, `${id}.class`),
      `WM_CLASS(STRING) = "${wmClass}", "${wmClass}"\n`,
    );
    writeFileSync(
      join(fake, `${id}.info`),
      `  Width: ${size}\n  Height: ${size}\n  Map State: ${shown ? "IsViewable" : "IsUnMapped"}\n`,
    );
  }
  if (active !== undefined) writeFileSync(join(fake, "active"), `${active}\n`);
};

const windows = (...args: Array<string>) => {
  const result = Bun.spawnSync(["bash", script, ...args], {
    env: {
      PATH: `${join(dir, "bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      FAKE: fake,
      CG_WINDOWS_PROC: join(dir, "proc"),
    },
  });
  return { stdout: result.stdout.toString(), exitCode: result.exitCode };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-session-windows-"));
  fake = join(dir, "fake");
  for (const path of ["bin", "fake", "proc/600"])
    mkdirSync(join(dir, path), { recursive: true });
  writeFileSync(join(dir, "proc/600/environ"), "HOME=/x\0DISPLAY=:7\0");
  executable(
    "pgrep",
    'case "$2" in *steamrt64*) echo 600 ;; *) exit 1 ;; esac',
  );
  executable("timeout", 'shift; exec "$@"');
  const display = '[ "$DISPLAY" = ":7" ] || exit 1';
  executable(
    "xprop",
    `${display}\nif [ "$1" = -root ]; then cat "$FAKE/list"; else cat "$FAKE/$2.class"; fi`,
  );
  executable("xwininfo", `${display}\ncat "$FAKE/$2.info"`);
  executable(
    "xdotool",
    `${display}
case "$1" in
  getactivewindow) cat "$FAKE/active" ;;
  getwindowname) cat "$FAKE/$2.title" ;;
  windowactivate) echo "$2" >"$FAKE/activated" ;;
esac`,
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("cg-session-windows", () => {
  it("lists managed windows oldest first and marks the active one", () => {
    setWindows(
      [
        { id: 30, title: "Settings\twith\nbreaks" },
        { id: 20, title: "Игра" },
        { id: 10, title: "Steam", wmClass: "steam" },
      ],
      20,
    );
    expect(windows("list")).toEqual({
      stdout: "10\t0\tSteam\n20\t1\tИгра\n30\t0\tSettings with breaks\n",
      exitCode: 0,
    });
  });

  it("hides Steam service, tiny and unmapped windows but keeps an untitled game", () => {
    setWindows([
      { id: 10, title: "Chromium clipboard", wmClass: "steam" },
      { id: 20, title: "", wmClass: "steam" },
      { id: 30, title: "Tray", size: 20 },
      { id: 40, title: "Hidden", shown: false },
      { id: 50, title: "", wmClass: "steam_app_10" },
    ]);
    expect(windows("list")).toEqual({ stdout: "50\t0\t\n", exitCode: 0 });
  });

  it("no windows is an empty list, a silent X11 is an error", () => {
    writeFileSync(join(fake, "list"), "_NET_CLIENT_LIST:  not found.\n");
    expect(windows("list")).toEqual({ stdout: "", exitCode: 0 });
    rmSync(join(fake, "list"));
    expect(windows("list").exitCode).toBe(1);
  });

  it("focuses only a window from the list", () => {
    setWindows([{ id: 20, title: "Игра" }]);
    expect(windows("focus", "20").exitCode).toBe(0);
    expect(readFileSync(join(fake, "activated"), "utf8")).toBe("20\n");
    expect(windows("focus", "21").exitCode).toBe(3);
    expect(windows("focus", "20;id").exitCode).toBe(2);
    expect(windows().exitCode).toBe(2);
  });
});
