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
 * Фейковые `legendary` и `proton` — на отдельных путях (CG_EGS_LEGENDARY/CG_EGS_PROTON), как в
 * cgLaunch.test.ts: дописывают свой argv в общий журнал (LOG). cg-egs-meta — настоящий (python3,
 * путь к нему на PATH), его правильность проверяет отдельный describe.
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
let log: string;

const writeExecutable = (path: string, content: string) => {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
};

// Один фейковый legendary для всех сценариев (launch и install): поведение — через переменные
// окружения, которые launch()/install() передают вызову. auth/launch пишут в журнал вместе с
// содержимым файла этапа в момент вызова (FAKE_STAGE_FILE) — так проверяется порядок
// prepare → loading без подглядывания в промежуточное состояние после того, как процесс кончился.
// install/update пишут только свой argv; при cmd=update дополнительно журналят содержимое
// installed.json конфига ДО попытки (update-saw) — так виден перенос cg-egs-meta launch-config,
// случившийся раньше; дойдя до FAKE_SUCCEED_AT-й попытки — пишут installed.json/metadata сами,
// как настоящий Legendary после успешной установки.
const writeFakeLegendary = (path: string) =>
  writeExecutable(
    path,
    `#!/bin/bash
cmd="\${1:-}"
case "\${cmd}" in
  auth)
    echo "$* stage=$(cat "\${FAKE_STAGE_FILE:-/dev/null}" 2>/dev/null)" >> "\${LOG:?}"
    exit "\${FAKE_AUTH_EXIT:-0}"
    ;;
  launch)
    echo "$* stage=$(cat "\${FAKE_STAGE_FILE:-/dev/null}" 2>/dev/null)" >> "\${LOG:?}"
    exit "\${FAKE_LAUNCH_EXIT:-0}"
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
    if [ "\${n}" -lt "\${FAKE_SUCCEED_AT:-1}" ]; then
      exit 1
    fi
    mkdir -p "\${LEGENDARY_CONFIG_PATH}/metadata"
    app="\${FAKE_APP:-${APP}}"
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

// Фейковый proton: дописывает argv в журнал; если задан FAKE_ENV_FILE — дампит туда своё
// окружение (так проверяются переменные компата, которые launch-скрипт экспортирует перед вызовом).
const writeFakeProton = (proton: string) => {
  mkdirSync(proton, { recursive: true });
  writeExecutable(
    join(proton, "proton"),
    `#!/bin/bash
echo "$*" >> "\${LOG:?}"
[ -n "\${FAKE_ENV_FILE:-}" ] && env > "\${FAKE_ENV_FILE}"
exit 0
`,
  );
};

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
  log = join(dir, "log");
  mkdirSync(home, { recursive: true });
  writeFileSync(codeFile, "CODE");
  writeFakeLegendary(legendaryFake);
  writeFakeProton(protonDir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const launch = (env: Record<string, string>) =>
  Bun.spawnSync(["bash", launchScript], {
    env: {
      PATH: `${scriptsDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: home,
      CG_EGS_APP: APP,
      CG_EGS_STEAMAPPS: steamapps,
      CG_EGS_CONFIG: config,
      CG_EGS_CODE_FILE: codeFile,
      CG_EGS_STAGE_FILE: stageFile,
      CG_EGS_LEGENDARY: legendaryFake,
      CG_EGS_PROTON: protonDir,
      LOG: log,
      FAKE_STAGE_FILE: stageFile,
      ...env,
    },
  });

describe("cg-egs-launch", () => {
  it("auth with code, removes code file, sets virtual desktop, then launches", () => {
    const result = launch({
      CG_APP_ID: "1800000001",
      DISPLAY_SIZEW: "1280",
      DISPLAY_SIZEH: "720",
    });
    expect(result.exitCode).toBe(0);

    const lines = journal();
    expect(lines[0]).toBe("auth --token CODE stage=prepare");
    expect(lines[1]).toMatch(/^waitforexitandrun regedit \/S /);
    expect(lines[2]).toBe(
      `launch ${APP} --no-wine --skip-version-check --wrapper ${protonDir}/proton waitforexitandrun stage=loading`,
    );

    expect(existsSync(codeFile)).toBe(false);

    const regPath = lines[1].split(" ").pop()!;
    expect(readFileSync(regPath, "utf8")).toContain('"Default"="1280x720"');

    expect(readFileSync(stageFile, "utf8")).toBe("loading");
  });

  it("auth failure exits 3 without proton", () => {
    const result = launch({ CG_APP_ID: "1800000001", FAKE_AUTH_EXIT: "1" });
    expect(result.exitCode).toBe(3);
    expect(journal()).toEqual(["auth --token CODE stage=prepare"]);
    expect(readFileSync(stageFile, "utf8")).toBe("prepare");
  });

  it("GAMEID umu-0, STORE egs, compat data under compatdata/<CG_APP_ID>", () => {
    const envFile = join(dir, "proton-env");
    const result = launch({ CG_APP_ID: "1800000001", FAKE_ENV_FILE: envFile });
    expect(result.exitCode).toBe(0);

    const env = parseEnvFile(envFile);
    expect(env.GAMEID).toBe("umu-0");
    expect(env.STORE).toBe("egs");
    expect(env.STEAM_COMPAT_DATA_PATH).toBe(`${steamapps}/compatdata/1800000001`);
    expect(env.STEAM_COMPAT_CLIENT_INSTALL_PATH).toBe(`${home}/.local/share/Steam`);
    expect(env.STEAM_COMPAT_INSTALL_PATH).toBe(`${steamapps}/egs/${APP}`);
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
        LOG: log,
        FAKE_ATTEMPT_FILE: attemptFile,
        ...env,
      },
    });

  it("retries after a failed attempt and prints CG-EGS-DONE", () => {
    const result = install({ FAKE_SUCCEED_AT: "2" });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain(`CG-EGS-DONE version=1.2.3 size=555`);

    const installLines = journal().filter((l) => l.startsWith("install "));
    expect(installLines).toHaveLength(2);
    expect(installLines[0]).toBe(
      `install ${APP} --base-path ${installDir} --game-folder ${APP} --skip-sdl -y --max-shared-memory 1024 --max-workers 8`,
    );
  });

  it("login failure prints CG-EGS-LOGIN-FAILED and exits 3", () => {
    const result = install({ FAKE_AUTH_EXIT: "1" });
    expect(result.exitCode).toBe(3);
    expect(result.stdout.toString()).toContain("CG-EGS-LOGIN-FAILED");
    expect(journal().filter((l) => l.startsWith("install "))).toHaveLength(0);
    expect(existsSync(codeFile)).toBe(false);
  });

  it("update mode restores installed.json before legendary update", () => {
    const savedDir = join(installDir, APP, ".cg-egs");
    mkdirSync(savedDir, { recursive: true });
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

    const result = install({ CG_EGS_MODE: "update", FAKE_SUCCEED_AT: "1" });
    expect(result.exitCode).toBe(0);

    const seen = journal().find((l) => l.startsWith("update-saw: "));
    expect(seen).toBeDefined();
    const installed = JSON.parse(seen!.slice("update-saw: ".length));
    expect(installed[APP].install_path).toBe(join(installDir, APP));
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
  it("save then launch-config round trip rewrites install_path", () => {
    const config1 = join(dir, "config1");
    mkdirSync(join(config1, "metadata"), { recursive: true });
    writeFileSync(
      join(config1, "installed.json"),
      JSON.stringify({
        [APP]: { app_name: APP, version: "1.0.0", install_size: 1000, install_path: "/install/Hazelnut" },
      }),
    );
    writeFileSync(join(config1, "metadata", `${APP}.json`), JSON.stringify({ foo: "bar" }));

    const game = join(steamapps, "egs", APP);
    const dest = join(game, ".cg-egs");

    const save = Bun.spawnSync([metaScript, "save", config1, APP, dest]);
    expect(save.exitCode).toBe(0);
    expect(save.stdout.toString().trim()).toBe("version=1.0.0 size=1000");
    expect(JSON.parse(readFileSync(join(dest, "installed.json"), "utf8")).install_path).toBe(
      "/install/Hazelnut",
    );
    expect(JSON.parse(readFileSync(join(dest, "metadata.json"), "utf8"))).toEqual({ foo: "bar" });

    const config2 = join(dir, "config2");
    const launchConfig = Bun.spawnSync([metaScript, "launch-config", game, config2]);
    expect(launchConfig.exitCode).toBe(0);

    const installed2 = JSON.parse(readFileSync(join(config2, "installed.json"), "utf8"));
    expect(installed2[APP].install_path).toBe(game);
    expect(installed2[APP].version).toBe("1.0.0");
    expect(JSON.parse(readFileSync(join(config2, "metadata", `${APP}.json`), "utf8"))).toEqual({
      foo: "bar",
    });
  });
});
