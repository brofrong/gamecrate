import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Скрипт образа сессии: агент зовёт его `docker exec <container> cg-session-stage <appid>`
 * раз в 2 с.
 *
 * Фейковые `pgrep`/`xdotool`/`xwininfo` в `PATH` вместо настоящих:
 * - `pgrep` ищет по таблице процессов `${FAKE_PGREP_DIR}/processes` (строки «pid командная
 *   строка») настоящим `grep -E`, так что сам шаблон (`AppId=…`, `<буква>:\common\`,
 *   `ubuntu12_32/steam`) проверяется реальным регулярным выражением скрипта, а не угадыванием
 *   фейка; `pgrep -P <pid>` отдаёт `${FAKE_PGREP_DIR}/children-<pid>`.
 * - `xdotool search --onlyvisible --class/--pid …` отдаёт `${FAKE_XDOTOOL_DIR}/class-*`/`pid-*`
 *   (значение без `[^A-Za-z0-9_]`).
 * - `xdotool getwindowname <win>` отдаёт содержимое `${FAKE_XDOTOOL_DIR}/getwindowname-<win>`
 *   (окно Steam, вторая строка `dialog <заголовок>`): `setWindowName` пишет его как
 *   есть, включая перевод строки — проверка обрезки/очистки заголовка идёт в самом скрипте.
 * - `xwininfo -id <win>` отдаёт `${FAKE_XWININFO_DIR}/geom-<win>` (строки `Width:`/`Height:`).
 * - `xdotool` и `xwininfo` без `DISPLAY` падают с 1, как настоящие: `docker exec` его не передаёт,
 *   окружение X11 скрипт обязан взять из `/proc/<pid>/environ` до первого вызова.
 * - `timeout` — на этой машине нет ни GNU, ни BSD `timeout`; фейк ведёт себя как настоящий
 *   (SIGTERM и ненулевой код, если команда не успела), чтобы проверить, что сам скрипт не
 *   зависает на зависшем xdotool/xwininfo, а не угадывание фейка.
 */
const script = join(
  import.meta.dir,
  "../../../../images/session/cg-session-stage",
);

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
  writeFileSync(
    join(procDir, pid, "environ"),
    `DISPLAY=:0\0XAUTHORITY=${home}/.Xauthority\0`,
  );
};

const setWindowsByClass = (pattern: string, ids: string[]) =>
  writeLines(join(xdotoolDir, `class-${sanitize(pattern)}`), ids);

const setWindowsByPid = (pid: string, ids: string[]) =>
  writeLines(join(xdotoolDir, `pid-${pid}`), ids);

const setGeometry = (winId: string, width: number, height: number) =>
  writeFileSync(
    join(xwininfoDir, `geom-${winId}`),
    `  Width: ${width}\n  Height: ${height}\n`,
  );

// Заголовок окна для `xdotool getwindowname <win>`: пишется как есть, без очистки —
// обрезку до 120 символов и удаление `\n`/`\r` делает сам `cg-session-stage`, не фейк.
const setWindowName = (winId: string, name: string) =>
  writeFileSync(join(xdotoolDir, `getwindowname-${winId}`), name);

/** Окна в списке композитора: `pid` нет — игра его окну не проставила. */
const setClientList = (
  windows: ReadonlyArray<{ id: number; pid?: string; wmClass: string }>,
) => {
  writeFileSync(
    join(xdotoolDir, "xprop-root"),
    `_NET_CLIENT_LIST(WINDOW): window id # ${windows
      .map(({ id }) => `0x${id.toString(16)}`)
      .join(", ")}\n`,
  );
  for (const { id, pid, wmClass } of windows)
    writeFileSync(
      join(xdotoolDir, `xprop-0x${id.toString(16)}`),
      `${pid === undefined ? "_NET_WM_PID:  not found." : `_NET_WM_PID(CARDINAL) = ${pid}`}\n` +
        `WM_CLASS(STRING) = "${wmClass}", "${wmClass}"\n`,
    );
};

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

/** Действия запуска в журнале клиента; строки — как пишет Steam, время — `ageSeconds` назад. */
const setGameActions = (
  actions: ReadonlyArray<[appId: string, text: string]>,
  ageSeconds = 30,
) => {
  const at = new Date(Date.now() - ageSeconds * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  writeFileSync(
    join(home, ".local/share/Steam/logs/console_log.txt"),
    actions
      .map(
        ([appId, text]) =>
          `[${at}] GameAction [AppID ${appId}, ActionID 1] : LaunchApp ${text}\n`,
      )
      .join(""),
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

// Обёртка своей игры: `cg-game-exit` запускает `/opt/cg-game/run` напрямую,
// без Steam/reaper.
const addWrapper = () =>
  addProcess(WRAPPER_PID, "/usr/local/bin/cg-game-exit /opt/cg-game/run");

// Обёртка EGS-игры: `cg-game-exit` запускает `cg-egs-launch`, у неё
// есть промежуточный этап prepare/loading — файл этапа (см. ниже setEgsStage).
const addEgsWrapper = () =>
  addProcess(
    EGS_WRAPPER_PID,
    "/usr/local/bin/cg-game-exit /usr/local/bin/cg-egs-launch",
  );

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

const stage = (
  appId: string = APP_ID,
  extraEnv: Record<string, string> = {},
) => {
  const result = Bun.spawnSync(["bash", script, appId], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      FAKE_PGREP_DIR: pgrepDir,
      FAKE_XDOTOOL_DIR: xdotoolDir,
      FAKE_XWININFO_DIR: xwininfoDir,
      CG_STAGE_PROC: procDir,
      CG_EGS_STAGE_FILE: egsStageFile,
      HOME: home,
      TZ: "UTC",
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
case "\${cmd}" in
  search)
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
    ;;
  getwindowname)
    # Задача 7: заголовок окна для диалога Steam, фейк отдаёт файл как есть (включая перевод
    # строки, если тест его туда положил) — очистку делает сам скрипт, не фейк.
    winid="$1"
    f="\${dir}/getwindowname-\${winid}"
    [ -f "\${f}" ] || exit 1
    cat "\${f}"
    exit 0
    ;;
  *)
    exit 1
    ;;
esac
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

  writeExecutable(
    join(bin, "xprop"),
    `#!/bin/bash
set -u
[ -n "\${DISPLAY:-}" ] || exit 1
case "$1" in -root) f=root ;; -id) f="$2" ;; esac
cat "\${FAKE_XDOTOOL_DIR:?}/xprop-\${f}" 2>/dev/null
`,
  );

  // На этой машине нет ни GNU, ни BSD `timeout` (в образе сессии — coreutils, есть всегда):
  // как и xdotool/xwininfo, подменяем для теста. Поведение — как у настоящего: не успел за
  // "$1" секунд — SIGTERM и ненулевой код, а не зависание.
  // Сторож-таймер (`sleep "$dur"`) держится в фоне до своего истечения даже тогда, когда
  // настоящая команда уже отработала (нормальный случай почти всегда): его stdin/stdout/stderr
  // явно отвязаны от `/dev/null`, иначе он держал бы открытым дескриптор стандартного вывода
  // всего теста (который `Bun.spawnSync` читает через pipe) ещё секунду после каждого вызова —
  // при нескольких вызовах `timeout` подряд в одном тесте (несколько окон) это
  // складывалось и не укладывалось в таймаут самого теста.
  writeExecutable(
    join(bin, "timeout"),
    `#!/bin/bash
set -u
dur="$1"
shift
"$@" &
cmd_pid=$!
( sleep "\${dur}"; kill -TERM "\${cmd_pid}" 2>/dev/null ) </dev/null >/dev/null 2>&1 &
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

  it("visible when the game window does not name its process (Java games)", () => {
    setLoginLog(true);
    addClient();
    setClientEnviron(CLIENT_PID);
    setClientList([{ id: 0x3600002, wmClass: "Slay the Spire" }]);
    setGeometry("0x3600002", 1920, 1080);
    // Игра ещё не запущена — чужое окно не её.
    expect(stage().stdout).toBe("login");
    addReaper();
    expect(stage().stdout).toBe("visible");
    setGeometry("0x3600002", 6, 26);
    expect(stage().stdout).toBe("prepare");
  });

  it("Steam windows and windows of other processes are not the game's", () => {
    addClient();
    addReaper();
    setClientEnviron(CLIENT_PID);
    setClientList([
      { id: 0x10, wmClass: "steam" },
      { id: 0x20, wmClass: "steamwebhelper" },
      { id: 0x30, pid: "4242", wmClass: "helper" },
    ]);
    for (const id of ["0x10", "0x20", "0x30"]) setGeometry(id, 800, 600);
    expect(stage().stdout).toBe("prepare");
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
    expect(stage("--egs", { CG_APP_ID: EGS_APP_ID })).toEqual({
      stdout: "visible",
      exitCode: 0,
    });
  });

  it("egs stage: Wine Desktop of explorer.exe alone is not visible", () => {
    addEgsWrapper();
    setEgsStage("loading");
    // Окно «Wine Desktop» виртуального стола — у explorer.exe, занимает весь экран раньше, чем
    // игра что-то нарисовала: не должно считаться признаком visible.
    setPrefixProcess("951", EGS_APP_ID, "explorer.exe");
    setWindowsByPid("951", ["998"]);
    setGeometry("998", 1920, 1080);
    expect(stage("--egs", { CG_APP_ID: EGS_APP_ID })).toEqual({
      stdout: "loading",
      exitCode: 0,
    });
  });

  it("egs stage: another app's prefix does not count", () => {
    addEgsWrapper();
    setEgsStage("loading");
    // compatdata/18000000011 не должен совпасть с CG_APP_ID=1800000001 по префиксу номера.
    setPrefixProcess("952", `${EGS_APP_ID}1`, "Limbo.exe");
    setWindowsByPid("952", ["997"]);
    setGeometry("997", 1920, 1080);
    expect(stage("--egs", { CG_APP_ID: EGS_APP_ID })).toEqual({
      stdout: "loading",
      exitCode: 0,
    });
  });

  // Вторая строка `dialog <заголовок>` — видимое модальное окно Steam-клиента
  // (например, запрос подтверждения входа «Error - Steam»), которое не относится к игре.
  describe("dialog line", () => {
    it("prints the dialog title alongside login", () => {
      setLoginLog(true);
      addClient();
      setClientEnviron(CLIENT_PID);
      setWindowsByPid(CLIENT_PID, ["7001"]);
      setGeometry("7001", 300, 150);
      setWindowName("7001", "Error - Steam");
      expect(stage()).toEqual({
        stdout: "login\ndialog Error - Steam",
        exitCode: 0,
      });
    });

    it("prints the dialog title alongside prepare once reaper is running", () => {
      setLoginLog(true);
      addClient();
      addReaper();
      setClientEnviron(CLIENT_PID);
      setWindowsByPid(CLIENT_PID, ["7001"]);
      setGeometry("7001", 300, 150);
      setWindowName("7001", "Error - Steam");
      expect(stage()).toEqual({
        stdout: "prepare\ndialog Error - Steam",
        exitCode: 0,
      });
    });

    it("ignores Steam/Friends List windows but keeps looking for a real dialog", () => {
      addClient();
      setClientEnviron(CLIENT_PID);
      setWindowsByPid(CLIENT_PID, ["7001", "7002", "7003"]);
      setGeometry("7001", 300, 150);
      setGeometry("7002", 300, 150);
      setGeometry("7003", 300, 150);
      setWindowName("7001", "Steam");
      setWindowName("7002", "Friends List");
      setWindowName("7003", "Error - Steam");
      expect(stage()).toEqual({
        stdout: "steam\ndialog Error - Steam",
        exitCode: 0,
      });
    });

    it("a question inside the main Steam window is reported from the client log", () => {
      setLoginLog(true);
      addClient();
      setClientEnviron(CLIENT_PID);
      setGameActions([
        [APP_ID, 'changed task to ShowEula with ""'],
        [APP_ID, 'waiting for user response to ShowEula ""'],
        ["1", 'changed task to Completed with ""'],
      ]);
      expect(stage().stdout).toBe("login\ndialog Лицензионное соглашение");
      setGameActions([[APP_ID, 'waiting for user response to NewTask ""']]);
      expect(stage().stdout).toBe("login\ndialog Steam: NewTask");
    });

    it("a tip in a nameless Steam dialog is told apart by the client log", () => {
      setLoginLog(true);
      addClient();
      setClientEnviron(CLIENT_PID);
      setWindowsByPid(CLIENT_PID, ["7001"]);
      setGeometry("7001", 800, 600);
      setWindowName("7001", "Steam Dialog");
      expect(stage().stdout).toBe("login\ndialog Steam Dialog");
      setGameActions([
        [APP_ID, 'waiting for user response to ShowInterstitials ""'],
      ]);
      expect(stage().stdout).toBe("login\ndialog Подсказка Steam перед игрой");
    });

    it("an answered question and another game's question are not reported", () => {
      setLoginLog(true);
      addClient();
      setClientEnviron(CLIENT_PID);
      setGameActions([
        [APP_ID, 'waiting for user response to ShowEula ""'],
        [APP_ID, 'changed task to SynchronizingCloud with ""'],
        [`${APP_ID}0`, 'waiting for user response to ShowEula ""'],
      ]);
      expect(stage().stdout).toBe("login");
    });

    it("a question Steam answers itself within a second is not reported", () => {
      setLoginLog(true);
      addClient();
      setClientEnviron(CLIENT_PID);
      setGameActions(
        [[APP_ID, 'waiting for user response to ShowInterstitials ""']],
        1,
      );
      expect(stage().stdout).toBe("login");
    });

    it("Steam notifications are not questions", () => {
      setLoginLog(true);
      addClient();
      setClientEnviron(CLIENT_PID);
      setWindowsByPid(CLIENT_PID, ["7001"]);
      setGeometry("7001", 300, 150);
      setWindowName("7001", "notificationtoasts_202171002252_desktop");
      expect(stage().stdout).toBe("login");
    });

    it("prints nothing extra when only Steam and Friends List windows exist", () => {
      addClient();
      setClientEnviron(CLIENT_PID);
      setWindowsByPid(CLIENT_PID, ["7001", "7002"]);
      setGeometry("7001", 300, 150);
      setGeometry("7002", 300, 150);
      setWindowName("7001", "Steam");
      setWindowName("7002", "Friends List");
      expect(stage()).toEqual({ stdout: "steam", exitCode: 0 });
    });

    // Полный список игнора по живому снятию: пустой заголовок уже отдельно
    // проверен ниже, остальные — здесь одним прогоном по каждому заголовку.
    const IGNORED_DIALOG_TITLES = [
      "Steam",
      "steam",
      "steamwebhelper",
      "Chromium clipboard",
      "Untitled",
      "Friends List",
    ];

    for (const title of IGNORED_DIALOG_TITLES) {
      it(`ignores the "${title}" window title`, () => {
        addClient();
        setClientEnviron(CLIENT_PID);
        setWindowsByPid(CLIENT_PID, ["7008"]);
        setGeometry("7008", 300, 150);
        setWindowName("7008", title);
        expect(stage()).toEqual({ stdout: "steam", exitCode: 0 });
      });
    }

    it("finds the dialog on a steamwebhelper-like descendant of the client, not only the client itself", () => {
      setLoginLog(true);
      addClient();
      setClientEnviron(CLIENT_PID);
      const helperPid = "650";
      // Клиент сам окна не открывает — только его потомок (как steamwebhelper в жизни):
      // проверяем вторую половину `for pid in "${client}" $(descendants "${client}")`.
      setChildren(CLIENT_PID, [helperPid]);
      setWindowsByPid(helperPid, ["7009"]);
      setGeometry("7009", 300, 150);
      setWindowName("7009", "Error - Steam");
      expect(stage()).toEqual({
        stdout: "login\ndialog Error - Steam",
        exitCode: 0,
      });
    });

    it("ignores a window with an empty title", () => {
      addClient();
      setClientEnviron(CLIENT_PID);
      setWindowsByPid(CLIENT_PID, ["7006"]);
      setGeometry("7006", 300, 150);
      setWindowName("7006", "");
      expect(stage()).toEqual({ stdout: "steam", exitCode: 0 });
    });

    it("ignores windows smaller than 64x64", () => {
      addClient();
      setClientEnviron(CLIENT_PID);
      setWindowsByPid(CLIENT_PID, ["7004"]);
      setGeometry("7004", 40, 40);
      setWindowName("7004", "Error - Steam");
      expect(stage()).toEqual({ stdout: "steam", exitCode: 0 });
    });

    it("does not look for a dialog once the game window is already visible", () => {
      addReaper();
      addClient();
      setClientEnviron(CLIENT_PID);
      setWindowsByClass(`^steam_app_${APP_ID}$`, ["12345"]);
      setGeometry("12345", 1920, 1080);
      // Если бы проверка окна Steam всё же запускалась, это окно выглядело бы как диалог —
      // убеждаемся, что этапа `visible` достаточно, чтобы её не запускать вовсе.
      setWindowsByPid(CLIENT_PID, ["7005"]);
      setGeometry("7005", 300, 150);
      setWindowName("7005", "Error - Steam");
      expect(stage()).toEqual({ stdout: "visible", exitCode: 0 });
    });

    it("strips the newline and truncates the title to 120 chars", () => {
      addClient();
      setClientEnviron(CLIENT_PID);
      setWindowsByPid(CLIENT_PID, ["7007"]);
      setGeometry("7007", 300, 150);
      const rawTitle = `${"A".repeat(90)}\n${"B".repeat(110)}`; // 200 символов + перевод строки
      setWindowName("7007", rawTitle);
      const expectedTitle = `${"A".repeat(90)}${"B".repeat(30)}`; // первые 120 символов, без \n
      expect(stage()).toEqual({
        stdout: `steam\ndialog ${expectedTitle}`,
        exitCode: 0,
      });
    });

    it("gives up the dialog search after an overall deadline, well before many slow per-window checks would add up (Review F6)", () => {
      addClient();
      setClientEnviron(CLIENT_PID);
      // Много потомков клиента Steam, каждый с медленным (но не зависающим — короче
      // x11_timeout_sec) `xdotool search`: без общего дедлайна их кумулятивное время заметно
      // превысило бы dialog_deadline_sec (4 с) — 15 потомков × 0.5 с ≈ 7.5 с.
      const descendants = Array.from({ length: 15 }, (_, i) => `71${10 + i}`);
      setChildren(CLIENT_PID, descendants);
      writeExecutable(
        join(bin, "xdotool"),
        `#!/bin/bash
set -u
dir="\${FAKE_XDOTOOL_DIR:?}"
[ -n "\${DISPLAY:-}" ] || exit 1
cmd="$1"
shift
case "\${cmd}" in
  search)
    sleep 0.5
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
    ;;
  getwindowname)
    winid="$1"
    f="\${dir}/getwindowname-\${winid}"
    [ -f "\${f}" ] || exit 1
    cat "\${f}"
    exit 0
    ;;
  *)
    exit 1
    ;;
esac
`,
      );

      const start = Date.now();
      const result = stage();
      const elapsedMs = Date.now() - start;

      // Ни одно окно не совпадает (файлов xdotool для этих pid нет) — строки `dialog` не будет
      // ни с дедлайном, ни без него; разница видна только по времени.
      expect(result).toEqual({ stdout: "steam", exitCode: 0 });
      // С дедлайном — около 4 с (SECONDS считает целыми секундами, так что чуть меньше —
      // не ошибка); без него — ~7.5 с (15 потомков × 0.5 с).
      expect(elapsedMs).toBeGreaterThanOrEqual(3000);
      expect(elapsedMs).toBeLessThan(6000);
    }, 20_000);
  });
});
