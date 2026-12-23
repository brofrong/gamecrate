// Proton при создании префикса дважды зовёт глобальный `sync()`, а тот ждёт
// запись всех грязных страниц хоста: на свободном хосте ~6 с, на занятом —
// минуты, процесс в состоянии D не убить. С готовым префиксом своей версии
// Proton его не создаёт и `sync()` не зовёт. В самой сборке `os.sync()` отключён
// (`NO_SYNC`): один сброс на диск делает `syncApps` перед переносом.
//
// Шаблон лежит в `compatdata/<appid>` библиотеки — в lower тома `apps` каждой
// сессии: сессия видит его без правки запуска и пишет только в свой upper.
// Копия в upper сессии (375 МБ на каждый старт — те же грязные страницы) и
// отдельный overlay-том отвергнуты. Цена: lower под живым overlay той же игры
// менять нельзя, поэтому перенос только без контейнеров `cg.app=<appid>`
// (иначе `deferred` — повтор при следующем поводе). `appInUse` проверяется и до
// сборки, чтобы не собирать впустую, и перед переносом. Устаревший (`stale`)
// шаблон сессии видят до пересборки: Proton обновляет его в своём upper без
// создания префикса и без `sync()`.
//
// Помощник собирает по тем же путям, что в сессии: пути Proton в `config_info`,
// ссылки на dll и шрифты и диск `s:` должны совпасть. Префикс пишется не в upper
// (там просвечивал бы старый шаблон из lower), а в tmpfs поверх
// `compatdata/<appid>`, копируется в `build` и переносится в библиотеку `rename` (одна ФС).
//
// Умолчания `pfx/user.reg` и `drive_c/users/steamuser` остаются в шаблоне: при
// готовом `creation_sync_guard` Proton их не создаёт, и новый игрок остался бы
// без HKCU и `%USERPROFILE%`; файлы игрока из профиля ложатся сверху и
// перекрывают эти умолчания. Найден `steam_autocloud.vdf` — шаблон не
// переносится. `MachineGuid` общий у всех игроков игры до пересборки (без
// шаблона он новый на каждую сессию; с аккаунтом не связан).
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Semaphore,
} from "effect";
import { isEgsAppId } from "@cg/rpc";
import { AgentConfig, type AgentConfigValues } from "./config";
import { type ContainerSpec, DockerClient } from "./DockerClient";
import { FreeSpace, hasFreeSpace } from "./DiskSpace";
import { findEgsGame } from "./egs/EgsGames";
import { helperSpec, runHelper } from "./Helper";
import {
  cleanup,
  installLayers,
  mountsFor,
  type Overlays,
  prepare,
  removeVolumes,
  STEAM_DIR,
  STEAMAPPS_DIR,
  syncApps,
} from "./Overlay";
import { cachePrefix, TEMPLATE_MARKER, templateDir } from "./prefixCache";
import { type Redist, redistOf } from "./redist";
import { activeTools, localSteamapps, type ToolsLayers } from "./toolsSlots";
import { getPath, isInstallDir, parseAppManifest, parseVdf } from "./steam/vdf";

export const TEMPLATE_PROTON_DIR = "Proton - Experimental";
/** Должна совпадать с `ARG GE_PROTON` в `images/session/Dockerfile`. */
export const EGS_PROTON_BUILD = "GE-Proton11-17";
/** Дольше установка не ждёт: сборка продолжается в фоне. */
export const TEMPLATE_INSTALL_WAIT = Duration.minutes(2);
/** Зависший Wine держал бы очередь шаблонов вечно. */
export const TEMPLATE_BUILD_TIMEOUT = Duration.minutes(10);
/**
 * Proton после создания префикса запускает команду через `steam.exe`, а тот без
 * клиента Steam падает (`abort()` — 3). Готовность проверяется по файлам.
 */
const PROTON_WITHOUT_STEAM_EXIT = 3;
/**
 * Копия рантайма pressure-vessel (~609 МБ) в tmpfs — не грязные страницы хоста
 * перед `sync()` Proton. `exec`: оттуда запускается `pv-adverb`.
 */
const RUNTIME_COPY_DIR = "/tmp/cg-pv";
const EXE_DEPTH = 4;
/** В домашнем каталоге: `/usr` и `/opt` pressure-vessel подменяет своими. */
const HELPER_DIR = "/home/ubuntu/.cg-pfx";
const REDIST_FILE = "redist.cmd";
const BUILD_DIR = "/home/ubuntu/.cg-build";
/** `proton` — скрипт на Python: `sitecustomize` исполняется до него. */
const NO_SYNC = "import os\nos.sync = lambda: None\n";

export interface ProtonTool {
  readonly dirName: string;
  /** Первая строка его `version`, напр. `1791989105 experimental-11.0-20261014`. */
  readonly build: string;
  /** Из `require_tool_appid`. */
  readonly runtimeDirName: string;
}

export type TemplateOutcome =
  "fresh" | "built" | "deferred" | "skipped" | "failed";

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

const readText = (path: string) => {
  try {
    return lstat(path)?.isFile() === true
      ? readFileSync(path, "utf8")
      : undefined;
  } catch {
    return undefined;
  }
};

const firstLine = (text: string | undefined) =>
  text?.split("\n")[0]?.trim() || undefined;

export const installDirOf = (steamapps: string, appId: number) => {
  const fields = parseAppManifest(
    readText(join(steamapps, `appmanifest_${appId}.acf`)) ?? "",
  );
  const dir = fields?.installdir;
  return isInstallDir(dir) ? dir : undefined;
};

/** `stack` — каталоги `steamapps` в порядке слоёв сессии, верхний первым. */
export const readProtonTool = (
  ...stack: ReadonlyArray<string>
): ProtonTool | undefined => {
  const proton = stack
    .map((steamapps) => join(steamapps, "common", TEMPLATE_PROTON_DIR))
    .find((dir) => lstat(dir) !== undefined);
  if (proton === undefined) return undefined;
  const build = firstLine(readText(join(proton, "version")));
  if (build === undefined || lstat(join(proton, "proton"))?.isFile() !== true)
    return undefined;
  const toolAppId = getPath(
    parseVdf(readText(join(proton, "toolmanifest.vdf")) ?? ""),
    ["manifest", "require_tool_appid"],
  );
  if (typeof toolAppId !== "string" || !/^[1-9]\d{0,9}$/.test(toolAppId))
    return undefined;
  for (const steamapps of stack) {
    const runtimeDirName = installDirOf(steamapps, Number(toolAppId));
    if (
      runtimeDirName !== undefined &&
      lstat(
        join(steamapps, "common", runtimeDirName, "_v2-entry-point"),
      )?.isFile() === true
    )
      return { dirName: TEMPLATE_PROTON_DIR, build, runtimeDirName };
  }
  return undefined;
};

/** Тот Proton, на котором игра запустится в сессии этого воркера. */
export const sessionProtonTool = (
  config: AgentConfigValues,
  tools: ToolsLayers | undefined,
) =>
  readProtonTool(
    ...(tools === undefined ? [] : [tools.steamapps]),
    localSteamapps(config),
  );

const markerOf = (build: string, redist: Redist | undefined) =>
  [build, ...(redist === undefined ? [] : [redist.names.join(", ")]), ""].join(
    "\n",
  );

/** `Pick`: у EGS-игры настоящего `ProtonTool` нет, только `EGS_PROTON_BUILD`. */
export const templateState = (
  dir: string,
  tool: Pick<ProtonTool, "build">,
  redist?: Redist,
): "fresh" | "missing" | "stale" => {
  const marker = readText(join(dir, TEMPLATE_MARKER));
  if (marker === undefined) return "missing";
  const fresh =
    firstLine(marker) === tool.build &&
    (redist === undefined || marker === markerOf(tool.build, redist));
  return fresh ? "fresh" : "stale";
};

/** Ссылки не разыменовываются. */
const walk = (
  dir: string,
  depth: number,
  visit: (path: string, name: string) => boolean,
): boolean => {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isFile() && visit(path, entry.name)) return true;
    if (entry.isDirectory() && depth > 1 && walk(path, depth - 1, visit))
      return true;
  }
  return false;
};

export const hasWindowsExe = (dir: string, depth = EXE_DEPTH) =>
  walk(dir, depth, (_path, name) => name.toLowerCase().endsWith(".exe"));

const ELF_MAGIC = "\u007fELF";

const isElf = (path: string) => {
  let file: number | undefined;
  try {
    file = openSync(path, "r");
    const head = Buffer.alloc(ELF_MAGIC.length);
    readSync(file, head);
    return head.toString("latin1") === ELF_MAGIC;
  } catch {
    return false;
  } finally {
    if (file !== undefined) closeSync(file);
  }
};

/**
 * Нативным Linux-играм Proton не нужен. `.exe` бывает и у них: сборки Mono (Celeste) держат в нём
 * байт-код, а запускают его программой Linux рядом. Глубже корня не смотрим: там у Windows-игр
 * встречаются чужие серверы и утилиты.
 */
export const needsPrefix = (dir: string) =>
  hasWindowsExe(dir) &&
  !walk(dir, 1, (path, name) => !/\.so(\.|$)/.test(name) && isElf(path));

/** `steam_autocloud.vdf` — признак файлов игрока. */
export const playerDataIn = (dir: string): ReadonlyArray<string> => {
  const found: Array<string> = [];
  walk(dir, Number.POSITIVE_INFINITY, (path, name) => {
    if (name.toLowerCase() === "steam_autocloud.vdf")
      found.push(relative(dir, path));
    return false;
  });
  return found.sort();
};

/** Как у установщика: остатки после падения агента убирает `Installer.reconcile`. */
export const templateLayers = (
  config: AgentConfigValues,
  appId: number,
  tools?: ToolsLayers,
) => installLayers(config, `pfx-${appId}`, [], tools);

/** На ФС библиотеки, ради `rename`. */
const scratchOf = (config: AgentConfigValues, appId: number) =>
  join(
    Option.getOrThrowWith(
      config.installScratchDir,
      () => new Error("INSTALL_SCRATCH_DIR is not set"),
    ),
    `pfx-${appId}`,
  );

const buildDirOf = (config: AgentConfigValues, appId: number) =>
  join(scratchOf(config, appId), "build");

const helperDirOf = (config: AgentConfigValues, appId: number) =>
  join(scratchOf(config, appId), "helper");

const buildBinds = (config: AgentConfigValues, appId: number) => [
  `${buildDirOf(config, appId)}:${BUILD_DIR}`,
  `${helperDirOf(config, appId)}:${HELPER_DIR}:ro`,
];

/**
 * `cmd.exe` здесь не исполняется (`steam.exe` падает раньше), но префикс уже создан. Экран этому
 * шагу давать нельзя: `steam.exe` показал бы окно об ошибке и ждал ответа. Redist ставит
 * отдельный `runinprefix`: он идёт мимо `steam.exe`, а Wine перед ним запускается заново, уже с
 * экраном. Реестр на диск пишет `wineserver` при выходе.
 */
const BUILD_SCRIPT = `wine_exit() {
  export WINEPREFIX="$STEAM_COMPAT_DATA_PATH/pfx"
  timeout 20 "$1/files/bin/wineserver" -w || "$1/files/bin/wineserver" -k
  timeout 20 "$1/files/bin/wineserver" -w
}
env -u DISPLAY "$1/proton" waitforexitandrun 'C:\\windows\\system32\\cmd.exe' /c exit 0
code=$?
if [ -f "$2" ] && { [ $code -eq 0 ] || [ $code -eq ${PROTON_WITHOUT_STEAM_EXIT} ]; }; then
  wine_exit "$1"
  PROTON_USE_XALIA=0 timeout 240 "$1/proton" runinprefix cmd.exe /c "$3"
  wine_exit "$1"
  rm -rf "$STEAM_COMPAT_DATA_PATH"/pfx/drive_c/users/steamuser/AppData/Local/Temp/*
fi
exit $code`;

/**
 * Префикс — тысячи мелких файлов: на RAID Wine создаёт его минуты, поэтому он рождается в tmpfs и
 * переходит на диск одной копией. Установщикам redist и с `/quiet` нужно окно: без экрана они
 * выходят с 0x582.
 */
const WRAPPER = `if [ -f ${HELPER_DIR}/${REDIST_FILE} ]; then
  Xvfb :99 -screen 0 1280x720x24 -nolisten tcp >/dev/null 2>&1 &
  for _ in $(seq 100); do [ -S /tmp/.X11-unix/X99 ] && break; sleep 0.1; done
  export DISPLAY=:99
fi
"$@"
code=$?
cp -a "$STEAM_COMPAT_DATA_PATH/." ${BUILD_DIR}/ || exit 1
exit $code`;
const wrapped = (...command: ReadonlyArray<string>) => [
  "bash",
  "-c",
  WRAPPER,
  "wrapper",
  ...command,
];
const PREFIX_TMPFS = "exec,size=2g,mode=1777";

/**
 * Proton через Steam Linux Runtime, как его запускает Steam. `proot-bwrap`: в
 * контейнере нет user namespaces. `DBUS_SYSTEM_BUS_ADDRESS` пуст: шины в
 * помощнике нет, а адрес из образа pressure-vessel пробросил бы как bind.
 */
export const templateBuildSpec = (
  config: AgentConfigValues,
  appId: number,
  installDir: string,
  tool: ProtonTool,
): ContainerSpec => {
  const id = String(appId);
  const compatData = `${STEAMAPPS_DIR}/compatdata/${id}`;
  const runtime = `${STEAMAPPS_DIR}/common/${tool.runtimeDirName}`;
  const proton = `${STEAMAPPS_DIR}/common/${tool.dirName}`;
  return helperSpec(config, {
    name: `cg-i-pfx-${id}-build`,
    kind: "prefix-template",
    user: "1000",
    mounts: mountsFor(templateLayers(config, appId)),
    binds: buildBinds(config, appId),
    tmpfs: {
      [RUNTIME_COPY_DIR]: "exec,size=1g",
      [compatData]: PREFIX_TMPFS,
    },
    env: {
      HOME: "/home/ubuntu",
      SteamAppId: id,
      SteamGameId: id,
      STEAM_COMPAT_APP_ID: id,
      STEAM_COMPAT_DATA_PATH: compatData,
      STEAM_COMPAT_CLIENT_INSTALL_PATH: STEAM_DIR,
      STEAM_COMPAT_INSTALL_PATH: `${STEAMAPPS_DIR}/common/${installDir}`,
      STEAM_COMPAT_LIBRARY_PATHS: STEAMAPPS_DIR,
      STEAM_COMPAT_TOOL_PATHS: `${proton}:${runtime}`,
      PRESSURE_VESSEL_VARIABLE_DIR: RUNTIME_COPY_DIR,
      BWRAP: "/usr/local/bin/proot-bwrap",
      DBUS_SYSTEM_BUS_ADDRESS: "",
      PYTHONPATH: HELPER_DIR,
    },
    entrypoint: wrapped(
      `${runtime}/_v2-entry-point`,
      "--verb=waitforexitandrun",
      "--",
      "sh",
      "-c",
      BUILD_SCRIPT,
      "build",
      proton,
      `${HELPER_DIR}/${REDIST_FILE}`,
      `Z:${HELPER_DIR.replaceAll("/", "\\")}\\${REDIST_FILE}`,
    ),
  });
};

/**
 * GE-Proton запускается напрямую, как в `cg-egs-launch`. `GAMEID=umu-0` и
 * `STORE=egs` — чтобы protonfixes подобрал фиксы по базе umu, как в сессии.
 */
export const egsTemplateBuildSpec = (
  config: AgentConfigValues,
  appId: number,
): ContainerSpec => {
  const id = String(appId);
  const compatData = `${STEAMAPPS_DIR}/compatdata/${id}`;
  return helperSpec(config, {
    name: `cg-i-pfx-${id}-build`,
    kind: "prefix-template",
    user: "1000",
    mounts: mountsFor(templateLayers(config, appId)),
    binds: buildBinds(config, appId),
    tmpfs: { [compatData]: PREFIX_TMPFS },
    env: {
      STEAM_COMPAT_DATA_PATH: compatData,
      STEAM_COMPAT_CLIENT_INSTALL_PATH: STEAM_DIR,
      GAMEID: "umu-0",
      STORE: "egs",
      PYTHONPATH: HELPER_DIR,
    },
    entrypoint: wrapped(
      "/opt/ge-proton/proton",
      "waitforexitandrun",
      "C:\\windows\\system32\\cmd.exe",
      "/c",
      "exit",
      "0",
    ),
  });
};

/** `built` и `target` — на одной ФС. */
export const promoteTemplate = (
  built: string,
  target: string,
  trash: string,
) => {
  mkdirSync(dirname(target), { recursive: true });
  if (lstat(target) !== undefined) renameSync(target, trash);
  renameSync(built, target);
};

export interface PrefixTemplatesShape {
  /** Никогда не падает: сбой — `failed` и лог. */
  readonly ensure: (
    appId: number,
    /** Сессия этой игры только что кончилась. */
    played?: boolean,
  ) => Effect.Effect<TemplateOutcome>;
  /** Удалять шаблон, в который пишет Proton, нельзя. */
  readonly building: (appId: number) => boolean;
}

/** По умолчанию ничего не делает: тесты и агент без слоя. */
export const PrefixTemplates = Context.Reference<PrefixTemplatesShape>(
  "@cg/agent/PrefixTemplates",
  {
    defaultValue: () => ({
      ensure: () => Effect.succeed("skipped"),
      building: () => false,
    }),
  },
);

class BuildFailed extends Data.TaggedError("PrefixTemplateBuildFailed")<{
  readonly error: string;
}> {}

const make = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const docker = yield* DockerClient;
  const freeSpace = yield* FreeSpace;
  const scope = yield* Effect.scope;
  const services = yield* Effect.context<AgentConfig | DockerClient>();
  const inFlight = new Map<number, Deferred.Deferred<TemplateOutcome>>();
  const caching = yield* Semaphore.make(1);

  const skipped = (appId: number, why: string) =>
    Effect.logInfo("Prefix template skipped", { appId, why }).pipe(
      Effect.as<TemplateOutcome>("skipped"),
    );

  const fail = (error: string) => Effect.fail(new BuildFailed({ error }));

  const sync = <A>(what: string, f: () => A) =>
    Effect.try({
      try: f,
      catch: (cause) => new BuildFailed({ error: `${what}: ${String(cause)}` }),
    });

  /** Не вышло — только лог: уберёт старт агента. */
  const cleanupLogged = (overlays: Overlays, appId: number) =>
    cleanup(overlays).pipe(
      Effect.provideContext(services),
      Effect.catchTag("OverlayError", (error) =>
        Effect.logWarning("Removing prefix template layers failed", {
          appId,
          operation: error.operation,
          error: error.message,
        }),
      ),
    );

  /** Пока есть контейнер игры, её lower менять нельзя. */
  const appInUse = (appId: number) =>
    docker.listByLabel("cg.app").pipe(
      Effect.map((containers) =>
        containers.some(
          (container) => container.labels["cg.app"] === String(appId),
        ),
      ),
      Effect.mapError((error) => new BuildFailed({ error: error.message })),
    );

  const deferredInUse = (appId: number) =>
    Effect.logInfo("Prefix template deferred: app in use", { appId }).pipe(
      Effect.as("deferred" as const),
    );

  /** Слои убирает вызывающий. `stillPresent` — игру не удалили, пока шла сборка. */
  const buildAndPromote = (
    appId: number,
    overlays: Overlays,
    build: string,
    redist: Redist | undefined,
    spec: ContainerSpec,
    stillPresent: () => boolean,
  ) =>
    Effect.gen(function* () {
      const built = buildDirOf(config, appId);
      yield* cleanup(overlays).pipe(
        Effect.provideContext(services),
        Effect.mapError(
          (error) => new BuildFailed({ error: `cleanup: ${error.message}` }),
        ),
      );
      yield* prepare(overlays).pipe(
        Effect.provideContext(services),
        Effect.mapError(
          (error) => new BuildFailed({ error: `prepare: ${error.message}` }),
        ),
      );
      yield* sync("mkdir", () => {
        mkdirSync(built, { recursive: true });
        const helper = helperDirOf(config, appId);
        mkdirSync(helper, { recursive: true });
        writeFileSync(join(helper, "sitecustomize.py"), NO_SYNC);
        if (redist !== undefined)
          writeFileSync(join(helper, REDIST_FILE), redist.script);
      });
      yield* runHelper(spec, Effect.void, [0, PROTON_WITHOUT_STEAM_EXIT]).pipe(
        Effect.provideService(DockerClient, docker),
        Effect.mapError((error) => new BuildFailed({ error: error.message })),
        Effect.timeoutOrElse({
          duration: TEMPLATE_BUILD_TIMEOUT,
          orElse: () => fail("Proton did not finish in time"),
        }),
      );
      yield* removeVolumes(overlays).pipe(
        Effect.provideContext(services),
        Effect.mapError(
          (error) =>
            new BuildFailed({ error: `removeVolumes: ${error.message}` }),
        ),
      );
      if (
        lstat(join(built, "version"))?.isFile() !== true ||
        lstat(join(built, "pfx", "creation_sync_guard")) === undefined
      )
        return yield* fail("Proton did not create the prefix");
      const playerData = playerDataIn(built);
      if (playerData.length > 0) {
        yield* Effect.logError("Prefix template has player data", {
          appId,
          paths: playerData,
        });
        return "failed" as const;
      }
      // Не встал — не повод оставаться без шаблона: Steam поставит его в сессии сам.
      const registry = readText(join(built, "pfx", "system.reg")) ?? "";
      const missing = (redist?.names ?? []).filter(
        (name) => !registry.includes(`"${name}"=dword:`),
      );
      if (missing.length > 0)
        yield* Effect.logWarning("Prefix template lacks redistributables", {
          appId,
          missing,
        });
      yield* sync("marker", () =>
        writeFileSync(join(built, TEMPLATE_MARKER), markerOf(build, redist)),
      );
      yield* syncApps(overlays, built).pipe(
        Effect.provideContext(services),
        Effect.mapError(
          (error) => new BuildFailed({ error: `sync: ${error.message}` }),
        ),
      );
      // Ещё раз: сессия игры могла стартовать, пока шла сборка.
      if (yield* appInUse(appId)) return yield* deferredInUse(appId);
      // Игру могли удалить, пока шла сборка: `building(appId)` этого не
      // страхует (CLI — отдельный процесс, а в одном процессе есть гонка
      // `ensure`/`moveToTrash`). Шаблон удалённой игры стал бы сиротой.
      if (!stillPresent())
        return yield* skipped(appId, "game was removed during the build");
      yield* sync("promote", () =>
        promoteTemplate(
          built,
          templateDir(config, appId),
          join(scratchOf(config, appId), "old"),
        ),
      );
      yield* Effect.logInfo("Prefix template built", { appId, build });
      return "built" as const;
    });

  /** Без single-flight. `settle` — исход до уборки слоёв: на RAID она долгая. */
  const build = (
    appId: number,
    settle: (outcome: TemplateOutcome) => Effect.Effect<unknown>,
  ): Effect.Effect<TemplateOutcome> =>
    Effect.gen(function* () {
      if (Option.isNone(config.installScratchDir))
        return yield* skipped(appId, "no INSTALL_SCRATCH_DIR");
      const steamapps = localSteamapps(config);
      // Одни на всю сборку: активный слот может смениться, пока она идёт.
      const tools = isEgsAppId(appId) ? undefined : activeTools(config);

      let buildVersion: string;
      let redist: Redist | undefined;
      let spec: ContainerSpec;
      let stillPresent: () => boolean;
      if (isEgsAppId(appId)) {
        // Всегда GE-Proton образа сессии, а не Proton библиотеки Steam.
        if (Option.isNone(findEgsGame(config, appId)))
          return yield* skipped(appId, "app is not in the library");
        buildVersion = EGS_PROTON_BUILD;
        spec = egsTemplateBuildSpec(config, appId);
        stillPresent = () => Option.isSome(findEgsGame(config, appId));
      } else {
        const tool = sessionProtonTool(config, tools);
        if (tool === undefined)
          return yield* skipped(
            appId,
            `no ${TEMPLATE_PROTON_DIR} in the library`,
          );
        const installDir = installDirOf(steamapps, appId);
        if (installDir === undefined)
          return yield* skipped(appId, "app is not in the library");
        if (!needsPrefix(join(steamapps, "common", installDir)))
          return yield* skipped(appId, "not a Windows game");
        buildVersion = tool.build;
        redist = redistOf(
          readText(join(steamapps, `appmanifest_${appId}.acf`)) ?? "",
          [...(tools === undefined ? [] : [tools.steamapps]), steamapps],
        );
        spec = templateBuildSpec(config, appId, installDir, tool);
        stillPresent = () => installDirOf(steamapps, appId) !== undefined;
      }
      if (
        templateState(
          templateDir(config, appId),
          { build: buildVersion },
          redist,
        ) === "fresh"
      )
        return "fresh" as const;
      if (
        !(yield* hasFreeSpace(
          freeSpace,
          config.installScratchDir.value,
          config.minFreeGb,
        ))
      )
        return yield* skipped(appId, "not enough free disk space");
      // Игра занята — не собирать впустую: перенести шаблон всё равно нельзя.
      const inUse = yield* appInUse(appId).pipe(
        Effect.catchTag("PrefixTemplateBuildFailed", (error) =>
          Effect.logError("Prefix template build failed", {
            appId,
            error: error.error,
          }).pipe(Effect.as(undefined)),
        ),
      );
      if (inUse === undefined) return "failed" as const;
      if (inUse) return yield* deferredInUse(appId);
      const overlays = templateLayers(config, appId, tools);
      return yield* buildAndPromote(
        appId,
        overlays,
        buildVersion,
        redist,
        spec,
        stillPresent,
      ).pipe(
        Effect.catchTag("PrefixTemplateBuildFailed", (error) =>
          Effect.logError("Prefix template build failed", {
            appId,
            error: error.error,
          }).pipe(Effect.as<TemplateOutcome>("failed")),
        ),
        Effect.tap(settle),
        Effect.ensuring(cleanupLogged(overlays, appId)),
      );
    }).pipe(
      Effect.catchDefect((defect) =>
        Effect.logError("Prefix template build failed", {
          appId,
          error: String(defect),
        }).pipe(Effect.as<TemplateOutcome>("failed")),
      ),
    );

  const ensure = (
    appId: number,
    played = false,
  ): Effect.Effect<TemplateOutcome> =>
    Effect.suspend(() => {
      if (!Number.isSafeInteger(appId) || appId <= 0)
        return Effect.logError("Prefix template for an invalid appId", {
          appId,
        }).pipe(Effect.as<TemplateOutcome>("failed"));
      const running = inFlight.get(appId);
      if (running !== undefined) return Deferred.await(running);
      // Синхронно до первого `yield`: второй `ensure` той же игры увидит запись.
      const deferred = Deferred.makeUnsafe<TemplateOutcome>();
      inFlight.set(appId, deferred);
      // Сборка — в scope сервиса: прерывание ожидающего (таймаут установщика) её не прерывает.
      return Effect.forkIn(
        build(appId, (outcome) => Deferred.succeed(deferred, outcome)).pipe(
          Effect.tap((outcome) => Deferred.succeed(deferred, outcome)),
          Effect.tap((outcome) =>
            outcome === "fresh" || outcome === "built"
              ? caching
                  .withPermit(cachePrefix(appId, played))
                  .pipe(
                    Effect.provideContext(services),
                    Effect.provideService(FreeSpace, freeSpace),
                  )
              : Effect.void,
          ),
          Effect.ensuring(
            Effect.suspend(() => {
              inFlight.delete(appId);
              return Deferred.succeed(deferred, "failed");
            }),
          ),
        ),
        scope,
      ).pipe(Effect.andThen(Deferred.await(deferred)));
    });

  const building = (appId: number) => inFlight.has(appId);

  return { ensure, building } satisfies PrefixTemplatesShape;
});

/**
 * Сборки идут в scope слоя, по одной на игру. `PrefixTemplates` —
 * `Context.Reference`, поэтому в типе слоя он не виден (`never`), но слой его кладёт.
 */
export const prefixTemplatesLayer: Layer.Layer<
  never,
  never,
  AgentConfig | DockerClient
> = Layer.effect(PrefixTemplates, make);
