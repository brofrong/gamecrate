import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Скрипт образа сессии: агент зовёт его `docker exec <container> cg-session-stage <appid>`
 * раз в 2 с (план «экран загрузки», §4.1).
 *
 * Фейковые `pgrep`/`xdotool`/`xwininfo` в `PATH` вместо настоящих:
 * - `pgrep` ищет по таблице процессов `${FAKE_PGREP_DIR}/processes` (строки «pid командная
 *   строка») настоящим `grep -E`, так что сам шаблон (`AppId=…`, `<буква>:\common\`,
 *   `ubuntu12_32/steam`) проверяется реальным регулярным выражением скрипта, а не угадыванием
 *   фейка; `pgrep -P <pid>` отдаёт `${FAKE_PGREP_DIR}/children-<pid>`.
 * - `xdotool search --onlyvisible --class/--pid …` отдаёт `${FAKE_XDOTOOL_DIR}/class-*`/`pid-*`
 *   (значение без `[^A-Za-z0-9_]`).
 * - `xwininfo -id <win>` отдаёт `${FAKE_XWININFO_DIR}/geom-<win>` (строки `Width:`/`Height:`).
 * - `xdotool` и `xwininfo` без `DISPLAY` падают с 1, как настоящие: `docker exec` его не передаёт,
 *   окружение X11 скрипт обязан взять из `/proc/<pid>/environ` до первого вызова.
 * - `timeout` — на этой машине нет ни GNU, ни BSD `timeout`; фейк ведёт себя как настоящий
 *   (SIGTERM и ненулевой код, если команда не успела), чтобы проверить, что сам скрипт не
 *   зависает на зависшем xdotool/xwininfo, а не угадывание фейка.
 */
const script = join(import.meta.dir, "../../../images/session/cg-session-stage");

const APP_ID = "1966900";
const REAPER_PID = "500";
const CLIENT_PID = "600";
const WRAPPER_PID = "800";
const EGS_WRAPPER_PID = "900";
const EGS_APP_ID = "1800000001";
const COMPAT_BASE = "/home/ubuntu/.local/share/Steam/steamapps";

let dir: string;
let bin: string;
let pgrepDir: string;
let xdotoolDir: string;
let xwininfoDir: string;
let procDir: string;
let home: string;
let egsStageFile: string;
let processes: string[];

const writeExecutable = (path: string, content: string) => {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
};

const sanitize = (value: string) => value.replace(/[^A-Za-z0-9_]/g, "_");

const writeLines = (path: string, lines: string[]) =>
  writeFileSync(path, lines.length ? `${lines.join("\n")}\n` : "");

const addProcess = (pid: string, cmdline: string) => {
  processes.push(`${pid} ${cmdline}`);
  writeLines(join(pgrepDir, "processes"), processes);
};

const setChildren = (parentPid: string, children: string[]) =>
  writeLines(join(pgrepDir, `children-${parentPid}`), children);

const setClientEnviron = (pid: string) => {
  mkdirSync(join(procDir, pid), { recursive: true });
  writeFileSync(join(procDir, pid, "environ"), `DISPLAY=:0\0XAUTHORITY=${home}/.Xauthority\0`);
};

const setWindowsByClass = (pattern: string, ids: string[]) =>
  writeLines(join(xdotoolDir, `class-${sanitize(pattern)}`), ids);

const setWindowsByPid = (pid: string, ids: string[]) =>
  writeLines(join(xdotoolDir, `pid-${pid}`), ids);

const setGeometry = (winId: string, width: number, height: number) =>
  writeFileSync(join(xwininfoDir, `geom-${winId}`), `  Width: ${width}\n  Height: ${height}\n`);

const setLoginLog = (hasEntry: boolean) => {
  const logDir = join(home, ".local/share/Steam/logs");
  mkdirSync(logDir, { recursive: true });
  writeFileSync(
    join(logDir, "steamui_login.txt"),
    hasEntry
      ? "[2026-10-27 09:04:32] [ None ] SetLoginState: WaitingForNetwork - OK\n"
      : "[2026-10-27 09:04:00] [ None ] SomethingElse\n",
  );
};

// Клиент Steam + reaper этой игры: общий фон для тестов этапов "login" и позже.
const addClient = () =>
  addProcess(
    CLIENT_PID,
    `/home/ubuntu/.local/share/Steam/ubuntu12_32/steam -srt-logger-opened -silent -applaunch ${APP_ID}`,
  );

const addReaper = () =>
  addProcess(
    REAPER_PID,
    `/home/ubuntu/.local/share/Steam/ubuntu12_32/reaper SteamLaunch AppId=${APP_ID} -- ` +
      "/home/ubuntu/.local/share/Steam/steamapps/common/SteamLinuxRuntime_4/_v2-entry-point",
  );

// Обёртка своей игры (план «свои игры»): `cg-game-exit` запускает `/opt/cg-game/run` напрямую,
// без Steam/reaper.
const addWrapper = () =>
  addProcess(WRAPPER_PID, "/usr/local/bin/cg-game-exit /opt/cg-game/run");

// Обёртка EGS-игры (план «Epic Games Store»): `cg-game-exit` запускает `cg-egs-launch`, у неё
// есть промежуточный этап prepare/loading — файл этапа (см. ниже setEgsStage).
const addEgsWrapper = () =>
  addProcess(EGS_WRAPPER_PID, "/usr/local/bin/cg-game-exit /usr/local/bin/cg-egs-launch");

const setEgsStage = (content: string) => writeFileSync(egsStageFile, content);

// Процесс дерева Wine-префикса игры, НЕ потомок обёртки (ppid 1, как на живой проверке на
// brofrong): в его environ — STEAM_COMPAT_DATA_PATH на префикс конкретной игры, в /proc/<pid>/comm —
// имя исполняемого файла (сравнение с "explorer.exe" — именно по comm).
const setPrefixProcess = (pid: string, appId: string, comm: string) => {
  mkdirSync(join(procDir, pid), { recursive: true });
  writeFileSync(
    join(procDir, pid, "environ"),
    `STEAM_COMPAT_DATA_PATH=${COMPAT_BASE}/compatdata/${appId}\0DISPLAY=:0\0XAUTHORITY=${home}/.Xauthority\0`,
  );
  writeFileSync(join(procDir, pid, "comm"), `${comm}\n`);
};

const stage = (appId: string = APP_ID, extraEnv: Record<string, string> = {}) => {
  const result = Bun.spawnSync(["bash", script, appId], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      FAKE_PGREP_DIR: pgrepDir,
      FAKE_XDOTOOL_DIR: xdotoolDir,
      FAKE_XWININFO_DIR: xwininfoDir,
      CG_STAGE_PROC: procDir,
      CG_EGS_STAGE_FILE: egsStageFile,
      HOME: home,
      ...extraEnv,
    },
  });
  return { stdout: result.stdout.toString().trim(), exitCode: result.exitCode };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-session-stage-"));
  bin = join(dir, "bin");
  pgrepDir = join(dir, "pgrep");
  xdotoolDir = join(dir, "xdotool");
  xwininfoDir = join(dir, "xwininfo");
  procDir = join(dir, "proc");
  home = join(dir, "home");
  egsStageFile = join(dir, "egs-stage");
  processes = [];
  mkdirSync(bin);
  mkdirSync(pgrepDir);
  mkdirSync(xdotoolDir);
  mkdirSync(xwininfoDir);
  mkdirSync(procDir);
  mkdirSync(home);

  writeExecutable(
    join(bin, "pgrep"),
    `#!/bin/bash
set -u
dir="\${FAKE_PGREP_DIR:?}"

if [ "\${1:-}" = "-P" ]; then
  f="\${dir}/children-$2"
  if [ -s "\${f}" ]; then
    cat "\${f}"
    exit 0
  fi
  exit 1
fi

pattern="$2"
procfile="\${dir}/processes"
found=1
if [ -f "\${procfile}" ]; then
  while IFS= read -r line; do
    [ -n "\${line}" ] || continue
    pid="\${line%% *}"
    cmdline="\${line#* }"
    if grep -Eq -- "\${pattern}" <<<"\${cmdline}"; then
      echo "\${pid}"
      found=0
    fi
  done <"\${procfile}"
fi
exit "\${found}"
`,
  );

  writeExecutable(
    join(bin, "xdotool"),
    `#!/bin/bash
set -u
dir="\${FAKE_XDOTOOL_DIR:?}"
# Как настоящий: без DISPLAY к X-серверу не подключиться (docker exec его не передаёт).
[ -n "\${DISPLAY:-}" ] || exit 1
cmd="$1"
shift
if [ "\${cmd}" != "search" ]; then
  exit 1
fi
mode=""
value=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --onlyvisible) ;;
    --class)
      shift
      mode=class
      value="$1"
      ;;
    --pid)
      shift
      mode=pid
      value="$1"
      ;;
  esac
  shift
done
safe=$(printf '%s' "\${value}" | tr -c 'A-Za-z0-9_' '_')
f="\${dir}/\${mode}-\${safe}"
[ -s "\${f}" ] && cat "\${f}"
exit 0
`,
  );

  writeExecutable(
    join(bin, "xwininfo"),
    `#!/bin/bash
set -u
dir="\${FAKE_XWININFO_DIR:?}"
[ -n "\${DISPLAY:-}" ] || exit 1
# вызывается как: xwininfo -id <winid>
winid="$2"
f="\${dir}/geom-\${winid}"
if [ -s "\${f}" ]; then
  cat "\${f}"
  exit 0
fi
exit 1
`,
  );

  // На этой машине нет ни GNU, ни BSD `timeout` (в образе сессии — coreutils, есть всегда):
  // как и xdotool/xwininfo, подменяем для теста. Поведение — как у настоящего: не успел за
  // "$1" секунд — SIGTERM и ненулевой код, а не зависание.
  writeExecutable(
    join(bin, "timeout"),
    `#!/bin/bash
set -u
dur="$1"
shift
"$@" &
cmd_pid=$!
( sleep "\${dur}"; kill -TERM "\${cmd_pid}" 2>/dev/null ) &
watcher_pid=$!
wait "\${cmd_pid}" 2>/dev/null
status=$?
kill "\${watcher_pid}" 2>/dev/null
exit "\${status}"
`,
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("cg-session-stage", () => {
  it("prints steam before the login log exists", () => {
    expect(stage()).toEqual({ stdout: "steam", exitCode: 0 });
  });

  it("prints login once SetLoginState is logged", () => {
    setLoginLog(true);
    expect(stage()).toEqual({ stdout: "login", exitCode: 0 });
  });

  it("prints prepare when reaper for the app runs", () => {
    setLoginLog(true);
    addReaper();
    expect(stage()).toEqual({ stdout: "prepare", exitCode: 0 });
  });

  it("prints loading when the game exe runs, not Proton's own exe", () => {
    addReaper();
    addProcess(
      "700",
      String.raw`\\?\S:\common\Proton - Experimental\files\share\wine\xalia.exe`,
    );
    expect(stage()).toEqual({ stdout: "prepare", exitCode: 0 });

    addProcess("701", String.raw`S:\common\1966900\Game.exe`);
    expect(stage()).toEqual({ stdout: "loading", exitCode: 0 });
  });

  it("prints visible for a steam_app_<appid> window", () => {
    addReaper();
    addClient();
    setClientEnviron(CLIENT_PID);
    setWindowsByClass(`^steam_app_${APP_ID}$`, ["12345"]);
    setGeometry("12345", 1920, 1080);
    expect(stage()).toEqual({ stdout: "visible", exitCode: 0 });
  });

  it("prints visible for a window of a reaper descendant", () => {
    addReaper();
    addClient();
    setClientEnviron(CLIENT_PID);
    setChildren(REAPER_PID, ["501"]);
    setWindowsByClass(`^steam_app_${APP_ID}$`, []);
    setWindowsByPid("501", ["999"]);
    setGeometry("999", 1280, 720);
    expect(stage()).toEqual({ stdout: "visible", exitCode: 0 });
  });

  it("64-bit client: takes the reaper itself, not launch-client quoting its command line", () => {
    // steamrt64 запускает игру через steam-runtime-launch-client: у него меньший pid, и его
    // командная строка содержит `… reaper SteamLaunch AppId=<appid> …` внутри `sh -c`, но
    // детей у него нет — игра живёт под службой запуска.
    addProcess(
      "450",
      "steam-runtime-launch-client --alongside-steam --forward-fd=152 -- " +
        "/home/ubuntu/.local/share/Steam/steamrt64/pv-runtime/steam-runtime-steamrt/bin/steam-runtime-supervisor " +
        "--terminate-when-signaled -- /bin/sh -c /usr/local/bin/cg-game-exit " +
        "/home/ubuntu/.local/share/Steam/steamrt64/steam-launch-wrapper -- " +
        `/home/ubuntu/.local/share/Steam/steamrt64/reaper SteamLaunch AppId=${APP_ID} -- x`,
    );
    addProcess(
      REAPER_PID,
      `/home/ubuntu/.local/share/Steam/steamrt64/reaper SteamLaunch AppId=${APP_ID} -- x`,
    );
    addProcess(
      CLIENT_PID,
      `/home/ubuntu/.local/share/Steam/steamrt64/steam -srt-logger-opened -silent -applaunch ${APP_ID}`,
    );
    setClientEnviron(CLIENT_PID);
    setChildren(REAPER_PID, ["501"]);
    setWindowsByPid("501", ["999"]);
    setGeometry("999", 1920, 1080);
    expect(stage()).toEqual({ stdout: "visible", exitCode: 0 });
  });

  it("ignores windows smaller than 64x64", () => {
    addReaper();
    addClient();
    setClientEnviron(CLIENT_PID);
    setWindowsByClass(`^steam_app_${APP_ID}$`, ["12345"]);
    setGeometry("12345", 32, 32);
    expect(stage()).toEqual({ stdout: "prepare", exitCode: 0 });
  });

  it("rejects a non-numeric appid with exit 2", () => {
    expect(stage("abc").exitCode).toBe(2);
  });

  it("does not hang when xdotool hangs: a non-visible stage still comes back quickly", () => {
    addReaper();
    addClient();
    setClientEnviron(CLIENT_PID);
    // Висит дольше, чем agent готов ждать между опросами (2 с) и дольше таймаута скрипта.
    // `exec` — иначе kill -TERM в фейковом `timeout` убьёт только интерпретатор-обёртку этого
    // скрипта, а сам `sleep` осиротеет и будет держать открытым пайп команды $(...) все 30 с.
    writeExecutable(join(bin, "xdotool"), "#!/bin/bash\nexec sleep 30\n");

    const start = Date.now();
    const result = stage();
    const elapsedMs = Date.now() - start;

    expect(result).toEqual({ stdout: "prepare", exitCode: 0 });
    expect(elapsedMs).toBeLessThan(5000);
  });

  it("own stage without wrapper prints computer", () => {
    expect(stage("--own")).toEqual({ stdout: "computer", exitCode: 0 });
  });

  it("own stage: loading while wrapper runs, visible with a big window", () => {
    addWrapper();
    expect(stage("--own")).toEqual({ stdout: "loading", exitCode: 0 });

    setChildren(WRAPPER_PID, ["801"]);
    setClientEnviron(WRAPPER_PID);
    setWindowsByPid("801", ["999"]);
    setGeometry("999", 1920, 1080);
    expect(stage("--own")).toEqual({ stdout: "visible", exitCode: 0 });
  });

  it("egs stage without wrapper prints computer", () => {
    expect(stage("--egs")).toEqual({ stdout: "computer", exitCode: 0 });
  });

  it("egs stage: prepare/loading by the stage file while wrapper runs", () => {
    addEgsWrapper();
    // Файла этапа ещё нет (cg-egs-launch его ещё не создал) — считаем prepare.
    expect(stage("--egs")).toEqual({ stdout: "prepare", exitCode: 0 });

    setEgsStage("loading");
    expect(stage("--egs")).toEqual({ stdout: "loading", exitCode: 0 });

    setEgsStage("prepare");
    expect(stage("--egs")).toEqual({ stdout: "prepare", exitCode: 0 });

    // Устаревшее/неизвестное содержимое — тоже prepare, а не падение.
    setEgsStage("garbage");
    expect(stage("--egs")).toEqual({ stdout: "prepare", exitCode: 0 });
  });

  it("egs stage: visible with a big window regardless of the stage file", () => {
    addEgsWrapper();
    setEgsStage("loading");
    setChildren(EGS_WRAPPER_PID, ["901"]);
    setClientEnviron(EGS_WRAPPER_PID);
    setWindowsByPid("901", ["999"]);
    setGeometry("999", 1920, 1080);
    expect(stage("--egs")).toEqual({ stdout: "visible", exitCode: 0 });
  });

  it("egs stage: visible when a prefix process (not a descendant) has a big window", () => {
    // Живая проверка на brofrong: окно игры принадлежит процессу с ppid 1 (переподвешен к init,
    // не к обёртке cg-game-exit) — находим его по STEAM_COMPAT_DATA_PATH в environ, а не по дереву.
    setPrefixProcess("950", EGS_APP_ID, "Limbo.exe");
    setWindowsByPid("950", ["999"]);
    setGeometry("999", 1920, 1080);
    expect(stage("--egs", { CG_APP_ID: EGS_APP_ID })).toEqual({ stdout: "visible", exitCode: 0 });
  });

  it("egs stage: Wine Desktop of explorer.exe alone is not visible", () => {
    addEgsWrapper();
    setEgsStage("loading");
    // Окно «Wine Desktop» виртуального стола — у explorer.exe, занимает весь экран раньше, чем
    // игра что-то нарисовала: не должно считаться признаком visible.
    setPrefixProcess("951", EGS_APP_ID, "explorer.exe");
    setWindowsByPid("951", ["998"]);
    setGeometry("998", 1920, 1080);
    expect(stage("--egs", { CG_APP_ID: EGS_APP_ID })).toEqual({ stdout: "loading", exitCode: 0 });
  });

  it("egs stage: another app's prefix does not count", () => {
    addEgsWrapper();
    setEgsStage("loading");
    // compatdata/18000000011 не должен совпасть с CG_APP_ID=1800000001 по префиксу номера.
    setPrefixProcess("952", `${EGS_APP_ID}1`, "Limbo.exe");
    setWindowsByPid("952", ["997"]);
    setGeometry("997", 1920, 1080);
    expect(stage("--egs", { CG_APP_ID: EGS_APP_ID })).toEqual({ stdout: "loading", exitCode: 0 });
  });
});
