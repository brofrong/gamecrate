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
 * Скрипты образа сессии и установщика EGS (план «Epic Games Store», 2026-12-07): cg-egs-launch —
 * CG_GAME сессии (вход по коду обмена Epic + GE-Proton), cg-egs-install — entrypoint установщика,
 * cg-egs-close — штатное закрытие Wine перед снятием профиля, cg-egs-meta (python3) — перенос
 * состояния Legendary между своим флет-файлом на игру и пустым tmpfs-конфигом Legendary.
 *
 * Раунд правок (разбор df8c6fb показал, что Legendary 0.21.1 почти всегда выходит 0 — проверено по
 * исходнику legendary/cli.py): фейковый `legendary` здесь ведёт себя как настоящий, а не как было
 * бы удобно скрипту — всегда exit 0; user.json пишет только при симулированном успешном входе;
 * неуспешная загрузка оставляет файл возобновления tmp/<app>.resume и не трогает installed.json;
 * `launch --json` печатает план запуска вместо того, чтобы самому ждать игру. `cg-egs-meta` вместо
 * настоящего использован через обёртку (metaWrap): она сама обрабатывает `logout` (пишет в журнал
 * порядок вызова, не стучится в сеть), а остальные подкоманды (`launch-config`/`save`/
 * `installed-version`/`launch-plan`) передаёт настоящему python3-скрипту — так корректность самого
 * моста между форматами проверяется реальной логикой, а порядок logout-после-игры — журналом.
 *
 * Фейковые `legendary` и `proton` — на отдельных путях (CG_EGS_LEGENDARY/CG_EGS_PROTON), как в
 * cgLaunch.test.ts: дописывают свой argv в общий журнал (LOG).
 */
const launchScript = join(import.meta.dir, "../../../images/session/cg-egs-launch");
const installScript = join(import.meta.dir, "../../../images/session/cg-egs-install");
const closeScript = join(import.meta.dir, "../../../images/session/cg-egs-close");
const metaScript = join(import.meta.dir, "../../../images/session/cg-egs-meta");
const scriptsDir = join(import.meta.dir, "../../../images/session");

const APP = "Hazelnut";

let dir: string;
let home: string;
let steamapps: string;
let config: string;
let codeFile: string;
let stageFile: string;
let legendaryFake: string;
let protonDir: string;
let metaWrap: string;
let game: string;
let log: string;

const writeExecutable = (path: string, content: string) => {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
};

// Фейковый legendary — поведение через переменные окружения, которые launch()/install() передают
// вызову:
// - auth: при FAKE_AUTH_FAIL=1 не пишет user.json (как настоящий Legendary при неуспехе — только
//   лог) и всё равно exit 0; иначе пишет user.json (access_token) — это и есть признак успеха,
//   который читает вызывающий скрипт вместо "$?".
// - launch --json: печатает план запуска (game_directory/game_executable/game_parameters/
//   egl_parameters/environment/working_directory) — ровно те поля, что разбирает cg-egs-meta
//   launch-plan; сам игру не ждёт (как настоящий — Popen и exit 0).
// - install/update: считает попытки через FAKE_ATTEMPT_FILE (во время всего прогона цикла попыток
//   в вызывающем скрипте — отдельный процесс на каждую попытку). До FAKE_SUCCEED_AT-й попытки
//   оставляет tmp/<app>.resume и НЕ трогает installed.json — ровно то, что оставляет прерванная
//   загрузка настоящего Legendary (тоже с exit 0). FAKE_UP_TO_DATE=1 — ничего не меняет (как
//   реальный `update`, которому нечего обновлять), но печатает в stdout фразу с «up to date» —
//   её вызывающий скрипт ищет grep'ом, раз версия не менялась (непроверенное по исходнику
//   предположение о точной формулировке, см. отчёт).
const writeFakeLegendary = (path: string) =>
  writeExecutable(
    path,
    `#!/bin/bash
cmd="\${1:-}"
case "\${cmd}" in
  auth)
    echo "$* stage=$(cat "\${FAKE_STAGE_FILE:-/dev/null}" 2>/dev/null)" >> "\${LOG:?}"
    mkdir -p "\${LEGENDARY_CONFIG_PATH:?}"
    if [ "\${FAKE_AUTH_FAIL:-0}" != "1" ]; then
      echo '{"access_token":"fake-token"}' > "\${LEGENDARY_CONFIG_PATH}/user.json"
    else
      echo "Login attempt failed" >&2
    fi
    exit 0
    ;;
  launch)
    echo "$* stage=$(cat "\${FAKE_STAGE_FILE:-/dev/null}" 2>/dev/null)" >> "\${LOG:?}"
    cat <<JSON
{"game_directory": "\${FAKE_GAME_DIR:?}", "game_executable": "\${FAKE_GAME_EXE:-Game.exe}", "game_parameters": ["--arg1"], "egl_parameters": ["-epicapp=X"], "environment": {"FOO": "bar"}, "working_directory": "\${FAKE_GAME_DIR:?}"}
JSON
    exit 0
    ;;
  install|update)
    echo "$*" >> "\${LOG:?}"
    if [ "\${cmd}" = update ]; then
      if [ -f "\${LEGENDARY_CONFIG_PATH}/installed.json" ]; then
        printf 'update-saw: %s\\n' "$(cat "\${LEGENDARY_CONFIG_PATH}/installed.json")" >> "\${LOG}"
      else
        echo "update-saw: MISSING" >> "\${LOG}"
      fi
    fi
    n=0
    [ -f "\${FAKE_ATTEMPT_FILE:-/dev/null}" ] && n=$(cat "\${FAKE_ATTEMPT_FILE}")
    n=$((n + 1))
    [ -n "\${FAKE_ATTEMPT_FILE:-}" ] && echo "\${n}" > "\${FAKE_ATTEMPT_FILE}"
    app="\${FAKE_APP:-${APP}}"
    mkdir -p "\${LEGENDARY_CONFIG_PATH}/tmp"
    if [ "\${FAKE_UP_TO_DATE:-0}" = "1" ]; then
      echo "All done! No updates available, already up to date."
      exit 0
    fi
    if [ "\${n}" -lt "\${FAKE_SUCCEED_AT:-1}" ]; then
      touch "\${LEGENDARY_CONFIG_PATH}/tmp/\${app}.resume"
      echo "Download failed" >&2
      exit 0
    fi
    rm -f "\${LEGENDARY_CONFIG_PATH}/tmp/\${app}.resume"
    mkdir -p "\${LEGENDARY_CONFIG_PATH}/metadata"
    printf '{"%s": {"app_name": "%s", "version": "%s", "install_size": %s}}' \\
      "\${app}" "\${app}" "\${FAKE_VERSION:-1.2.3}" "\${FAKE_SIZE:-555}" \\
      > "\${LEGENDARY_CONFIG_PATH}/installed.json"
    echo '{}' > "\${LEGENDARY_CONFIG_PATH}/metadata/\${app}.json"
    exit 0
    ;;
esac
exit 0
`,
  );

// Фейковый proton: дописывает argv в журнал; если задан FAKE_ENV_FILE — дампит туда своё окружение
// (так проверяются переменные компата и слитое environment из launch --json). Вызов на самой игре —
// с кодом FAKE_GAME_EXIT, чтобы проверить, что этот код долетает до выхода всего скрипта.
//
// Вызов на regedit (виртуальный рабочий стол) имитирует настоящий Wine: сам всегда exit 0, но
// по умолчанию "принимает" .reg-файл — пишет "Desktop"="Default" в
// "${STEAM_COMPAT_DATA_PATH}/pfx/user.reg" (ровно то, что проверяет вызывающий скрипт вместо кода
// выхода). FAKE_REGEDIT_SILENT_FAIL=1 — молчаливый отказ настоящего Wine на .reg без заголовка
// "Windows Registry Editor Version 5.00" (всё равно exit 0, но user.reg не трогает). FAKE_REG_COPY —
// копия .reg-файла в сторону ДО того, как вызывающий скрипт удалит временный файл после запуска.
const writeFakeProton = (proton: string) => {
  mkdirSync(proton, { recursive: true });
  writeExecutable(
    join(proton, "proton"),
    `#!/bin/bash
echo "$*" >> "\${LOG:?}"
[ -n "\${FAKE_ENV_FILE:-}" ] && env > "\${FAKE_ENV_FILE}"
if [ "\${2:-}" = "regedit" ]; then
  [ -n "\${FAKE_REG_COPY:-}" ] && cp "$4" "\${FAKE_REG_COPY}" 2>/dev/null
  if [ "\${FAKE_REGEDIT_SILENT_FAIL:-0}" != "1" ]; then
    mkdir -p "\${STEAM_COMPAT_DATA_PATH:?}/pfx"
    printf '"Desktop"="Default"\\n' > "\${STEAM_COMPAT_DATA_PATH}/pfx/user.reg"
  fi
  exit 0
fi
exit "\${FAKE_GAME_EXIT:-0}"
`,
  );
};

// Обёртка cg-egs-meta для тестов launch/install: "logout" она обрабатывает сама — пишет в общий
// журнал факт вызова (так проверяется, что он случился ПОСЛЕ выхода игры), не стучась в сеть Epic
// настоящим logout; остальные подкоманды (launch-config/save/installed-version/launch-plan)
// передаёт настоящему python3-скрипту без изменений — их корректность отдельно проверяет
// describe("cg-egs-meta"). FAKE_LAUNCH_CONFIG_FAIL=1 — имитация неуспеха launch-config (ружьё
// правки: вызывающий скрипт должен упасть, а не проигнорировать её выход).
const writeMetaWrap = (path: string) =>
  writeExecutable(
    path,
    `#!/bin/bash
if [ "\${1:-}" = "logout" ]; then
  echo "logout" >> "\${LOG:?}"
  exit 0
fi
if [ "\${1:-}" = "launch-config" ] && [ "\${FAKE_LAUNCH_CONFIG_FAIL:-0}" = "1" ]; then
  exit 1
fi
exec python3 "${metaScript}" "$@"
`,
  );

const journal = () =>
  existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];

const parseEnvFile = (path: string) => {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-egs-"));
  home = join(dir, "home");
  steamapps = join(dir, "steamapps");
  config = join(dir, "config");
  codeFile = join(dir, "exchange-code");
  stageFile = join(dir, "stage");
  legendaryFake = join(dir, "legendary");
  protonDir = join(dir, "proton");
  metaWrap = join(dir, "cg-egs-meta-wrap");
  game = join(dir, "game");
  log = join(dir, "log");
  mkdirSync(home, { recursive: true });
  mkdirSync(game, { recursive: true });
  writeFileSync(codeFile, "CODE");
  writeFakeLegendary(legendaryFake);
  writeFakeProton(protonDir);
  writeMetaWrap(metaWrap);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const launch = (env: Record<string, string>) =>
  Bun.spawnSync(["bash", launchScript], {
    env: {
      PATH: `${scriptsDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: home,
      CG_EGS_APP: APP,
      CG_APP_ID: "1800000001",
      CG_EGS_STEAMAPPS: steamapps,
      CG_EGS_CONFIG: config,
      CG_EGS_CODE_FILE: codeFile,
      CG_EGS_STAGE_FILE: stageFile,
      CG_EGS_LEGENDARY: legendaryFake,
      CG_EGS_PROTON: protonDir,
      CG_EGS_META: metaWrap,
      LOG: log,
      FAKE_STAGE_FILE: stageFile,
      FAKE_GAME_DIR: game,
      ...env,
    },
  });

describe("cg-egs-launch", () => {
  it("auth with code, removes code file, sets virtual desktop, then runs the game via the launch plan", () => {
    const regCopy = join(dir, "reg-copy");
    const result = launch({ FAKE_REG_COPY: regCopy });
    expect(result.exitCode).toBe(0);

    const lines = journal();
    expect(lines[0]).toBe("auth --token CODE stage=prepare");
    expect(lines[1]).toMatch(/^waitforexitandrun regedit \/S /);
    expect(lines[2]).toBe(`launch ${APP} --json --skip-version-check stage=loading`);
    expect(lines[3]).toBe(`waitforexitandrun ${game}/Game.exe --arg1 -epicapp=X`);

    expect(existsSync(codeFile)).toBe(false);

    // Заголовок — первая строка файла, иначе `regedit /S` молча его отвергает (см. ниже).
    const regContent = readFileSync(regCopy, "utf8");
    expect(regContent.split("\n")[0]).toBe("Windows Registry Editor Version 5.00");
    expect(regContent).toContain('"Default"="1920x1080"');

    // Временный .reg удалён после запуска regedit, не оставлен в /tmp.
    const regPath = lines[1]!.split(" ").pop()!;
    expect(existsSync(regPath)).toBe(false);

    expect(readFileSync(stageFile, "utf8")).toBe("loading");
  });

  it("warns and still launches the game when Wine silently rejects the virtual desktop .reg", () => {
    const result = launch({ FAKE_REGEDIT_SILENT_FAIL: "1" });
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toContain(
      "[cg-egs-launch] virtual desktop regedit failed, continuing without it",
    );

    const lines = journal();
    expect(lines[3]).toBe(`waitforexitandrun ${game}/Game.exe --arg1 -epicapp=X`);
  });

  it("merges legendary's --json environment with the compat variables before running the game", () => {
    const envFile = join(dir, "proton-env");
    const result = launch({ FAKE_ENV_FILE: envFile });
    expect(result.exitCode).toBe(0);

    const env = parseEnvFile(envFile);
    expect(env.GAMEID).toBe("umu-0");
    expect(env.STORE).toBe("egs");
    expect(env.STEAM_COMPAT_DATA_PATH).toBe(`${steamapps}/compatdata/1800000001`);
    expect(env.STEAM_COMPAT_CLIENT_INSTALL_PATH).toBe(`${home}/.local/share/Steam`);
    expect(env.STEAM_COMPAT_INSTALL_PATH).toBe(`${steamapps}/egs/${APP}`);
    expect(existsSync(env.STEAM_COMPAT_DATA_PATH!)).toBe(true);
    // Из JSON-плана launch-plan — слито поверх окружения, а не потеряно.
    expect(env.FOO).toBe("bar");
  });

  it("the game's exit code propagates through the whole script", () => {
    const result = launch({ FAKE_GAME_EXIT: "7" });
    expect(result.exitCode).toBe(7);
  });

  it("auth failure (no user.json written) exits 3 without reaching proton", () => {
    const result = launch({ FAKE_AUTH_FAIL: "1" });
    expect(result.exitCode).toBe(3);
    // trap EXIT всегда зовёт logout (см. "logs out ... only after"), даже когда вход не прошёл.
    expect(journal()).toEqual(["auth --token CODE stage=prepare", "logout"]);
    expect(readFileSync(stageFile, "utf8")).toBe("prepare");
  });

  it("empty exchange code exits 3 without ever calling legendary auth", () => {
    writeFileSync(codeFile, "");
    const result = launch({});
    expect(result.exitCode).toBe(3);
    expect(journal()).toEqual(["logout"]);
    expect(readFileSync(stageFile, "utf8")).toBe("prepare");
  });

  it("a failed launch-config stops the script before calling legendary at all", () => {
    const result = launch({ FAKE_LAUNCH_CONFIG_FAIL: "1" });
    expect(result.exitCode).toBe(1);
    expect(journal()).toEqual(["logout"]);
    expect(existsSync(codeFile)).toBe(true);
  });

  it("logs out of the Epic session only after the game process has exited", () => {
    const result = launch({ FAKE_GAME_EXIT: "0" });
    expect(result.exitCode).toBe(0);

    const lines = journal();
    const gameLineIndex = lines.findIndex((l) => l.startsWith(`waitforexitandrun ${game}/`));
    const logoutLineIndex = lines.indexOf("logout");
    expect(gameLineIndex).toBeGreaterThanOrEqual(0);
    expect(logoutLineIndex).toBeGreaterThan(gameLineIndex);
  });
});

describe("cg-egs-install", () => {
  let installDir: string;
  let attemptFile: string;

  beforeEach(() => {
    installDir = join(dir, "install");
    attemptFile = join(dir, "attempts");
  });

  const install = (env: Record<string, string>) =>
    Bun.spawnSync(["bash", installScript], {
      env: {
        PATH: `${scriptsDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        HOME: home,
        CG_EGS_APP: APP,
        CG_EGS_MODE: "install",
        CG_EGS_INSTALL_DIR: installDir,
        CG_EGS_CONFIG: config,
        CG_EGS_CODE_FILE: codeFile,
        CG_EGS_LEGENDARY: legendaryFake,
        CG_EGS_META: metaWrap,
        LOG: log,
        FAKE_ATTEMPT_FILE: attemptFile,
        ...env,
      },
    });

  it("retries after a failed attempt (resume file, no installed.json entry) and prints CG-EGS-DONE", () => {
    const result = install({ FAKE_SUCCEED_AT: "2" });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain(`CG-EGS-DONE version=1.2.3 size=555`);

    const installLines = journal().filter((l) => l.startsWith("install "));
    expect(installLines).toHaveLength(2);
    expect(installLines[0]).toBe(
      `install ${APP} --base-path ${installDir} --game-folder ${APP} --skip-sdl -y --max-shared-memory 1024 --max-workers 8`,
    );
  });

  it("all CG_EGS_ATTEMPTS attempts failing exits 1 without printing CG-EGS-DONE", () => {
    const result = install({ FAKE_SUCCEED_AT: "99", CG_EGS_ATTEMPTS: "2" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).not.toContain("CG-EGS-DONE");

    const installLines = journal().filter((l) => l.startsWith("install "));
    expect(installLines).toHaveLength(2);
    expect(existsSync(join(config, "tmp", `${APP}.resume`))).toBe(true);
    // Неуспешная попытка (как настоящий Legendary) не создаёт запись в installed.json вовсе.
    expect(existsSync(join(config, "installed.json"))).toBe(false);
  });

  it("empty exchange code prints CG-EGS-LOGIN-FAILED and exits 3 without calling legendary", () => {
    writeFileSync(codeFile, "");
    const result = install({});
    expect(result.exitCode).toBe(3);
    expect(result.stdout.toString()).toContain("CG-EGS-LOGIN-FAILED");
    expect(journal()).toEqual(["logout"]);
  });

  it("login failure (no user.json written) prints CG-EGS-LOGIN-FAILED and exits 3", () => {
    const result = install({ FAKE_AUTH_FAIL: "1" });
    expect(result.exitCode).toBe(3);
    expect(result.stdout.toString()).toContain("CG-EGS-LOGIN-FAILED");
    expect(journal().filter((l) => l.startsWith("install "))).toHaveLength(0);
    expect(existsSync(codeFile)).toBe(false);
  });

  it("update mode: exact legendary argv, restores installed.json + manifest first, saves manifest back", () => {
    const savedDir = join(installDir, APP, ".cg-egs");
    const manifestsSrc = join(savedDir, "manifests");
    mkdirSync(manifestsSrc, { recursive: true });
    writeFileSync(
      join(savedDir, "installed.json"),
      JSON.stringify({
        app_name: APP,
        version: "1.0.0",
        install_size: 100,
        install_path: "/old/path",
      }),
    );
    writeFileSync(join(savedDir, "metadata.json"), "{}");
    writeFileSync(join(manifestsSrc, `${APP}_1.0.0.manifest`), "OLD-MANIFEST");

    const result = install({ CG_EGS_MODE: "update", FAKE_SUCCEED_AT: "1" });
    expect(result.exitCode).toBe(0);

    const updateLines = journal().filter((l) => l.startsWith("update "));
    expect(updateLines).toEqual([`update ${APP} -y --max-shared-memory 1024 --max-workers 8`]);

    const seen = journal().find((l) => l.startsWith("update-saw: "));
    expect(seen).toBeDefined();
    const installedBefore = JSON.parse(seen!.slice("update-saw: ".length));
    expect(installedBefore[APP].install_path).toBe(join(installDir, APP));
    // Манифест долетел в конфиг Legendary ДО вызова update — иначе update перекачал бы игру с нуля.
    expect(existsSync(join(config, "manifests", `${APP}_1.0.0.manifest`))).toBe(true);

    // После успеха cg-egs-meta save унёс манифест обратно в .cg-egs — в обе стороны.
    expect(readFileSync(join(savedDir, "manifests", `${APP}_1.0.0.manifest`), "utf8")).toBe(
      "OLD-MANIFEST",
    );
  });

  it("update mode: legendary saying it's already up to date (same version) still counts as success", () => {
    const savedDir = join(installDir, APP, ".cg-egs");
    mkdirSync(savedDir, { recursive: true });
    writeFileSync(
      join(savedDir, "installed.json"),
      JSON.stringify({ app_name: APP, version: "1.0.0", install_size: 100 }),
    );
    writeFileSync(join(savedDir, "metadata.json"), "{}");

    const result = install({ CG_EGS_MODE: "update", FAKE_UP_TO_DATE: "1" });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("CG-EGS-DONE version=1.0.0 size=100");
  });

  it("update mode: a failed launch-config stops the script before calling legendary", () => {
    const result = install({ CG_EGS_MODE: "update", FAKE_LAUNCH_CONFIG_FAIL: "1" });
    expect(result.exitCode).toBe(1);
    expect(journal().filter((l) => l.startsWith("update "))).toHaveLength(0);
  });
});

describe("cg-egs-close", () => {
  it("wineserver -k with WINEPREFIX of the app", () => {
    mkdirSync(join(protonDir, "files", "bin"), { recursive: true });
    writeExecutable(
      join(protonDir, "files", "bin", "wineserver"),
      `#!/bin/bash\necho "$* WINEPREFIX=\${WINEPREFIX:-}" >> "${log}"\n`,
    );

    const result = Bun.spawnSync(["bash", closeScript], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        CG_EGS_STEAMAPPS: steamapps,
        CG_EGS_PROTON: protonDir,
        CG_APP_ID: "1800000001",
      },
    });

    expect(result.exitCode).toBe(0);
    expect(journal()).toEqual([`-k WINEPREFIX=${steamapps}/compatdata/1800000001/pfx`]);
  });
});

describe("cg-egs-meta", () => {
  it("save then launch-config round trip rewrites install_path and carries manifests both ways", () => {
    const config1 = join(dir, "config1");
    mkdirSync(join(config1, "metadata"), { recursive: true });
    mkdirSync(join(config1, "manifests"), { recursive: true });
    writeFileSync(
      join(config1, "installed.json"),
      JSON.stringify({
        [APP]: {
          app_name: APP,
          version: "1.0.0",
          install_size: 1000,
          install_path: "/install/Hazelnut",
        },
      }),
    );
    writeFileSync(join(config1, "metadata", `${APP}.json`), JSON.stringify({ foo: "bar" }));
    writeFileSync(join(config1, "manifests", `${APP}_1.0.0.manifest`), "MANIFEST-BYTES");
    // Манифест другого приложения не должен попасть в выборку по шаблону <app>*.manifest.
    writeFileSync(join(config1, "manifests", "OtherGame_1.0.0.manifest"), "OTHER");

    const game1 = join(steamapps, "egs", APP);
    const dest = join(game1, ".cg-egs");

    const save = Bun.spawnSync([metaScript, "save", config1, APP, dest]);
    expect(save.exitCode).toBe(0);
    expect(save.stdout.toString().trim()).toBe("version=1.0.0 size=1000");
    expect(JSON.parse(readFileSync(join(dest, "installed.json"), "utf8")).install_path).toBe(
      "/install/Hazelnut",
    );
    expect(JSON.parse(readFileSync(join(dest, "metadata.json"), "utf8"))).toEqual({ foo: "bar" });
    expect(readFileSync(join(dest, "manifests", `${APP}_1.0.0.manifest`), "utf8")).toBe(
      "MANIFEST-BYTES",
    );
    expect(existsSync(join(dest, "manifests", "OtherGame_1.0.0.manifest"))).toBe(false);

    const config2 = join(dir, "config2");
    const launchConfig = Bun.spawnSync([metaScript, "launch-config", game1, config2]);
    expect(launchConfig.exitCode).toBe(0);

    const installed2 = JSON.parse(readFileSync(join(config2, "installed.json"), "utf8"));
    expect(installed2[APP].install_path).toBe(game1);
    expect(installed2[APP].version).toBe("1.0.0");
    expect(JSON.parse(readFileSync(join(config2, "metadata", `${APP}.json`), "utf8"))).toEqual({
      foo: "bar",
    });
    expect(readFileSync(join(config2, "manifests", `${APP}_1.0.0.manifest`), "utf8")).toBe(
      "MANIFEST-BYTES",
    );
  });

  it("installed-version prints the version when installed with no resume file", () => {
    const config1 = join(dir, "config-iv-ok");
    mkdirSync(config1, { recursive: true });
    writeFileSync(join(config1, "installed.json"), JSON.stringify({ [APP]: { version: "2.0.0" } }));

    const result = Bun.spawnSync([metaScript, "installed-version", config1, APP]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe("2.0.0");
  });

  it("installed-version fails when a resume file exists, even if installed.json has an entry", () => {
    const config1 = join(dir, "config-iv-resume");
    mkdirSync(join(config1, "tmp"), { recursive: true });
    writeFileSync(join(config1, "installed.json"), JSON.stringify({ [APP]: { version: "2.0.0" } }));
    writeFileSync(join(config1, "tmp", `${APP}.resume`), "");

    const result = Bun.spawnSync([metaScript, "installed-version", config1, APP]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
  });

  it("installed-version fails when the app is not in installed.json", () => {
    const config1 = join(dir, "config-iv-missing");
    mkdirSync(config1, { recursive: true });
    writeFileSync(join(config1, "installed.json"), JSON.stringify({}));

    const result = Bun.spawnSync([metaScript, "installed-version", config1, APP]);
    expect(result.exitCode).toBe(1);
  });

  it("launch-plan writes NUL-delimited argv/env and the cwd from legendary's --json output", () => {
    const jsonPath = join(dir, "launch.json");
    writeFileSync(
      jsonPath,
      JSON.stringify({
        game_directory: "/games/Hazelnut",
        game_executable: "Game.exe",
        game_parameters: ["--windowed"],
        egl_parameters: ["-epicapp=Hazelnut", "-epicenv=Prod"],
        environment: { FOO: "bar", BAZ: "1" },
        working_directory: "/games/Hazelnut",
      }),
    );
    const planDir = join(dir, "plan");

    const result = Bun.spawnSync([
      metaScript,
      "launch-plan",
      jsonPath,
      "/opt/ge-proton/proton",
      planDir,
    ]);
    expect(result.exitCode).toBe(0);

    const argv = readFileSync(join(planDir, "argv"), "utf8").split("\0").filter(Boolean);
    expect(argv).toEqual([
      "/opt/ge-proton/proton",
      "waitforexitandrun",
      "/games/Hazelnut/Game.exe",
      "--windowed",
      "-epicapp=Hazelnut",
      "-epicenv=Prod",
    ]);

    const envLines = readFileSync(join(planDir, "env"), "utf8").split("\0").filter(Boolean);
    expect(envLines.sort()).toEqual(["BAZ=1", "FOO=bar"]);

    expect(readFileSync(join(planDir, "cwd"), "utf8")).toBe("/games/Hazelnut");
  });

  it("logout deletes user.json even when there is no access_token to kill remotely", () => {
    const config1 = join(dir, "config-logout");
    mkdirSync(config1, { recursive: true });
    writeFileSync(join(config1, "user.json"), JSON.stringify({}));

    const result = Bun.spawnSync([metaScript, "logout", config1]);
    expect(result.exitCode).toBe(0);
    expect(existsSync(join(config1, "user.json"))).toBe(false);
  });

  it("logout is a no-op when there is no user.json at all", () => {
    const config1 = join(dir, "config-logout-missing");
    mkdirSync(config1, { recursive: true });

    const result = Bun.spawnSync([metaScript, "logout", config1]);
    expect(result.exitCode).toBe(0);
  });
});
