// Инструменты Steam (Proton и Steam Linux Runtime) на SCRATCH_DIR. Библиотека лежит на медленном
// диске, и сессии её не обновляют: Valve выпускает сборку новее — и каждая сессия качает её заново,
// десятки секунд перед игрой. Свежие копии держит анонимный steamcmd.
//
// Слот под смонтированным overlay менять нельзя, поэтому слотов два: сессии берут активный,
// обновляется другой, затем они меняются ролями. Слот новее библиотеки, а overlay сливает
// одноимённые каталоги, поэтому между ними лежит `mask`: whiteout на каждый инструмент прячет
// старую копию целиком.
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Data, Duration, Effect, Layer, Schedule } from "effect";
import { AgentConfig, type AgentConfigValues } from "./config";
import { FreeSpace } from "./DiskSpace";
import { type ContainerSpec, DockerClient } from "./DockerClient";
import { helperSpec, runHelper } from "./Helper";
import { PrefixTemplates } from "./PrefixTemplate";
import {
  formatVdf,
  getPath,
  isInstallDir,
  parseAppManifest,
  parseVdf,
  setPath,
} from "./steam/vdf";
import {
  activeTools,
  localSteamapps,
  keptToolsDir,
  slotLayers,
  type ToolsLayers,
  TOOLS_ACTIVE_FILE,
  TOOLS_LABEL,
  type ToolsSlot,
  toolsRoot,
} from "./toolsSlots";

/** Proton Experimental. */
export const PROTON_TOOL = 1493710;
/**
 * Soldier, scout, sniper (все — для нативных игр) и Proton: их steamcmd ставит без аккаунта. В
 * рантайме тысячи мелких файлов, и с HDD контейнер нативной игры собирается около минуты.
 */
export const ANONYMOUS_TOOLS = [
  1391110,
  1070560,
  1628350,
  PROTON_TOOL,
] as const;
/** Рантайм Proton: анонимному входу не отдаётся, копируется с диска. */
export const LIBRARY_TOOL = 4183110;
/**
 * Steamworks Common Redistributables: анонимно ставится без единого файла. Нужны только
 * Windows-играм, поэтому в слоте их может не быть.
 */
export const REDIST_TOOL = 228980;
/** Копируются из библиотеки или из того, что осталось от установки игры. */
export const COPIED_TOOLS = [LIBRARY_TOOL, REDIST_TOOL] as const;
/** Не игры: их Steam не запускает, префикс им не нужен. */
const NOT_GAMES: ReadonlySet<number> = new Set([
  ...ANONYMOUS_TOOLS,
  ...COPIED_TOOLS,
]);

const STEAMCMD_URL =
  "https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz";

/** Сверх `MIN_FREE_GB`: два слота по ~4 ГБ и запас на обновление. */
export const TOOLS_RESERVE_GB = 10;
/** Слот уже заполнен: старые файлы заменяются, место нужно лишь под загрузку. */
export const TOOLS_UPDATE_RESERVE_GB = 2;
const GiB = 1024 ** 3;

export const TOOLS_FIRST_CHECK = Duration.minutes(1);
export const TOOLS_REFRESH_EVERY = Duration.hours(1);
/** Воркер занят или обновление сорвалось — следующая попытка. */
export const TOOLS_RETRY_EVERY = Duration.minutes(5);
const BUSY_POLL = Duration.seconds(5);

/**
 * Строка `COPY` — `<appid>/<каталог>/<steamapps источника>`; с `+` перед appid — слой поверх уже
 * скопированного.
 */
export const COPY_TOOLS = `while IFS=/ read -r id dir from; do
  [ -n "$id" ] || continue
  case "$id" in
    +*) id="\${id#+}" ;;
    *) rm -rf "$apps/appmanifest_$id.acf" "$apps/common/$dir" ;;
  esac
  mkdir -p "$apps/common/$dir"
  cp -a "/$from/common/$dir/." "$apps/common/$dir/"
  cp "/$from/appmanifest_$id.acf" "$apps/"
done <<< "\${COPY:-}"`;

/**
 * Код выхода steamcmd не проверяется: он ненулевой и после самообновления. Готовность слота агент
 * судит по манифестам. Лишнее из `steamapps` (`libraryfolders.vdf` с путями steamcmd, остатки
 * загрузок) убирается: слот виден сессии как часть её библиотеки.
 */
export const REFRESH_SCRIPT = `set -euo pipefail
cd /tools
if [ ! -x cmd/steamcmd.sh ]; then
  rm -rf cmd cmd.new
  mkdir cmd.new
  curl -fsS --retry 3 --max-time 120 "$STEAMCMD_URL" | tar xz -C cmd.new
  mv cmd.new cmd
fi
apps="$SLOT/Steam/steamapps"
mkdir -p "$apps/common"
updates=()
for id in $TOOLS; do updates+=(+app_update "$id"); done
HOME="/tools/$SLOT" ./cmd/steamcmd.sh +login anonymous "\${updates[@]}" +quit \\
  || echo "steamcmd exited with $?"
${COPY_TOOLS}
find "$apps" -mindepth 1 -maxdepth 1 ! -name common ! -name 'appmanifest_*.acf' -exec rm -rf {} +
rm -rf "$SLOT/mask"
mkdir -p "$SLOT/mask/common"
for dir in "$apps"/common/*/; do
  mknod "$SLOT/mask/common/$(basename "$dir")" c 0 0
done
`;

export interface InstalledTool {
  readonly buildId: string;
  /**
   * Депо с их манифестами. Redist ставится не целиком, а депо по нуждам игр: при одной сборке
   * состав бывает разным.
   */
  readonly depots: ReadonlyArray<string>;
  readonly dirName: string;
}

export const installedDepots = (manifest: string): ReadonlyArray<string> => {
  const depots = getPath(parseVdf(manifest), ["AppState", "InstalledDepots"]);
  return typeof depots === "object"
    ? depots.map((node) => node.key).sort()
    : [];
};

const extraDepots = (
  next: Pick<InstalledTool, "depots">,
  present: Pick<InstalledTool, "depots">,
) => next.depots.filter((depot) => !present.depots.includes(depot));

/** В `next` есть то, чего нет в `present`: сборка новее или в той же есть другие депо. */
export const isNewerTool = (
  next: Pick<InstalledTool, "buildId" | "depots">,
  present: Pick<InstalledTool, "buildId" | "depots">,
) =>
  Number(next.buildId) > Number(present.buildId) ||
  (next.buildId === present.buildId && extraDepots(next, present).length > 0);

/**
 * Манифест `top` с депо, которые есть только в `base`: без записи о них Steam не поставит их
 * компоненты в префикс игры, даже если файлы на месте.
 */
export const mergeToolManifests = (top: string, base: string): string => {
  const parsed = parseVdf(top);
  if (parsed === undefined) return top;
  const baseTree = parseVdf(base);
  let tree = parsed;
  for (const block of ["InstalledDepots", "InstallScripts"]) {
    const own = getPath(parsed, ["AppState", block]);
    const other = getPath(baseTree, ["AppState", block]);
    if (typeof other !== "object") continue;
    const nodes = typeof own === "object" ? own : [];
    const keys = new Set(nodes.map((node) => node.key));
    tree = setPath(
      tree,
      ["AppState", block],
      [...nodes, ...other.filter((node) => !keys.has(node.key))],
    );
  }
  return formatVdf(tree);
};

const sameTool = (a: InstalledTool | undefined, b: InstalledTool | undefined) =>
  a?.buildId === b?.buildId && a?.depots.join() === b?.depots.join();

/** Не доставлен целиком (`StateFlags` не 4) или без каталога — `undefined`. */
export const readTool = (
  steamapps: string,
  appId: number,
): InstalledTool | undefined => {
  try {
    const text = readFileSync(
      join(steamapps, `appmanifest_${appId}.acf`),
      "utf8",
    );
    const fields = parseAppManifest(text);
    const dirName = fields?.installdir;
    if (
      fields?.StateFlags !== "4" ||
      !fields.buildid ||
      !isInstallDir(dirName) ||
      !lstatSync(join(steamapps, "common", dirName)).isDirectory()
    )
      return undefined;
    return { buildId: fields.buildid, depots: installedDepots(text), dirName };
  } catch {
    return undefined;
  }
};

/** Доставленные инструменты слота. */
export const slotToolIds = (
  tools: ToolsLayers | undefined,
): ReadonlySet<number> =>
  new Set(
    tools === undefined
      ? []
      : [...ANONYMOUS_TOOLS, ...COPIED_TOOLS].filter(
          (appId) => readTool(tools.steamapps, appId) !== undefined,
        ),
  );

export interface NewestCopy extends InstalledTool {
  /** Каталог самой свежей копии. */
  readonly steamapps: string;
  /** Копия с остальными депо: её файлы кладутся под свежую. */
  readonly base?: string;
}

/**
 * Самое свежее на диске: библиотека или то, что осталось от установки игры. Redist каждая
 * установка приносит со своим набором депо, поэтому его копии складываются.
 */
export const newestCopy = (
  config: AgentConfigValues,
  appId: number,
): NewestCopy | undefined => {
  const copies = [localSteamapps(config), keptToolsDir(config)].flatMap(
    (steamapps) => {
      const tool =
        steamapps === undefined ? undefined : readTool(steamapps, appId);
      return tool === undefined || steamapps === undefined
        ? []
        : [{ ...tool, steamapps }];
    },
  );
  const [first, second] = copies;
  if (first === undefined || second === undefined) return first;
  const [top, base] = isNewerTool(second, first)
    ? [second, first]
    : [first, second];
  const extra = extraDepots(base, top);
  if (appId !== REDIST_TOOL || base.dirName !== top.dirName || !extra.length)
    return top;
  return {
    ...top,
    depots: [...top.depots, ...extra].sort(),
    base: base.steamapps,
  };
};

/** Активный слот отстал от того, что уже лежит на диске. */
const copiesOutdated = (config: AgentConfigValues) => {
  const active = activeTools(config);
  return (
    active !== undefined &&
    COPIED_TOOLS.some(
      (appId) =>
        !sameTool(readTool(active.steamapps, appId), newestCopy(config, appId)),
    )
  );
};

const buildsOf = (steamapps: string) =>
  [
    ...ANONYMOUS_TOOLS.map(
      (appId) => readTool(steamapps, appId)?.buildId ?? "-",
    ),
    ...COPIED_TOOLS.map((appId) => {
      const tool = readTool(steamapps, appId);
      return tool === undefined
        ? "-"
        : [tool.buildId, ...tool.depots].join("+");
    }),
  ].join(" ");

const isSlot = (from: string): from is ToolsSlot =>
  from === "a" || from === "b";

export interface ToolCopy {
  readonly appId: number;
  readonly dirName: string;
  readonly from: ToolsSlot | string;
  /** Поверх уже скопированного с тем же `appId`. */
  readonly over?: boolean;
}

/** Каталог-источник в помощнике: слот уже виден в `/tools`, остальное монтируется. */
const mountOf = (config: AgentConfigValues, from: string) =>
  isSlot(from)
    ? `/tools/${from}/Steam/steamapps`
    : from === localSteamapps(config)
      ? "/library"
      : "/kept";

export const refreshSpec = (
  config: AgentConfigValues,
  slot: ToolsSlot,
  copies: ReadonlyArray<ToolCopy>,
): ContainerSpec => ({
  ...helperSpec(config, {
    name: "cg-steam-tools",
    kind: "steam-tools",
    user: "1000",
    binds: [
      `${toolsRoot(config)}:/tools`,
      ...new Set(
        copies
          .filter(({ from }) => !isSlot(from))
          .map(({ from }) => `${from}:${mountOf(config, from)}:ro`),
      ),
    ],
    env: {
      STEAMCMD_URL,
      SLOT: slot,
      TOOLS: ANONYMOUS_TOOLS.join(" "),
      // `/` в `dirName` не бывает (`isInstallDir`), поэтому он и разделитель.
      COPY: copies
        .map(
          ({ appId, dirName, from, over }) =>
            `${over ? "+" : ""}${appId}/${dirName}${mountOf(config, from)}`,
        )
        .join("\n"),
    },
    entrypoint: ["bash", "-c", REFRESH_SCRIPT],
  }),
  network: config.sessionNetwork,
});

export type RefreshOutcome =
  "updated" | "current" | "busy" | "no-space" | "failed";

class RefreshFailed extends Data.TaggedError("SteamToolsRefreshFailed")<{
  readonly error: string;
}> {}

const failed = (cause: unknown) =>
  new RefreshFailed({
    error: cause instanceof Error ? cause.message : String(cause),
  });

/** Скачивание мешало бы стриму и установке, поэтому обновление идёт только на свободном воркере. */
const workerBusy = Effect.gen(function* () {
  const docker = yield* DockerClient;
  for (const label of ["cg.session", "cg.install"])
    if (
      (yield* docker.listByLabel(label)).some((container) => container.running)
    )
      return true;
  return false;
}).pipe(Effect.mapError(failed));

const untilBusy = Effect.gen(function* () {
  while (!(yield* workerBusy)) yield* Effect.sleep(BUSY_POLL);
});

const slotInUse = (slot: ToolsSlot) =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const volumes = yield* docker.listVolumes(TOOLS_LABEL);
    return volumes.some((volume) => volume.labels[TOOLS_LABEL] === slot);
  }).pipe(Effect.mapError(failed));

/** Никогда не падает: без свежего слота сессии идут на прежнем или на библиотеке. */
export const refreshTools: Effect.Effect<
  RefreshOutcome,
  never,
  AgentConfig | DockerClient
> = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const freeSpace = yield* FreeSpace;
  const active = activeTools(config);
  const slot: ToolsSlot = active?.slot === "a" ? "b" : "a";
  if ((yield* workerBusy) || (yield* slotInUse(slot))) return "busy" as const;
  const target = slotLayers(config, slot);
  const filled = ANONYMOUS_TOOLS.every(
    (appId) => readTool(target.steamapps, appId) !== undefined,
  );
  const neededGb =
    config.minFreeGb + (filled ? TOOLS_UPDATE_RESERVE_GB : TOOLS_RESERVE_GB);
  const free = yield* freeSpace(config.scratchDir).pipe(
    Effect.mapError(failed),
  );
  if (free < neededGb * GiB) {
    yield* Effect.logWarning("No space for local Steam tools", {
      freeGb: Number((free / GiB).toFixed(1)),
      neededGb,
    });
    return "no-space" as const;
  }

  const sources = new Map(
    COPIED_TOOLS.map((appId) => [appId, newestCopy(config, appId)] as const),
  );
  const copies: Array<ToolCopy> = [];
  for (const [appId, source] of sources) {
    if (
      source === undefined ||
      sameTool(source, readTool(target.steamapps, appId))
    )
      continue;
    // Из активного слота быстрее: он на NVMe, а библиотека — на медленном диске.
    const inActive =
      active !== undefined &&
      sameTool(source, readTool(active.steamapps, appId));
    const { dirName } = source;
    if (inActive) copies.push({ appId, dirName, from: active.slot });
    else {
      if (source.base !== undefined)
        copies.push({ appId, dirName, from: source.base });
      copies.push({
        appId,
        dirName,
        from: source.steamapps,
        ...(source.base !== undefined && { over: true }),
      });
    }
  }
  yield* Effect.try({
    try: () => mkdirSync(toolsRoot(config), { recursive: true }),
    catch: failed,
  });
  const interrupted = yield* Effect.raceFirst(
    runHelper(refreshSpec(config, slot, copies), Effect.void).pipe(
      Effect.mapError(failed),
      Effect.as(false),
    ),
    untilBusy.pipe(Effect.as(true)),
  );
  if (interrupted) return "busy" as const;

  for (const { appId, from, over } of copies) {
    const base = sources.get(appId as (typeof COPIED_TOOLS)[number])?.base;
    if (over !== true || base === undefined) continue;
    const manifest = `appmanifest_${appId}.acf`;
    yield* Effect.try({
      try: () =>
        writeFileSync(
          join(target.steamapps, manifest),
          mergeToolManifests(
            readFileSync(join(from, manifest), "utf8"),
            readFileSync(join(base, manifest), "utf8"),
          ),
        ),
      catch: failed,
    });
  }
  for (const appId of ANONYMOUS_TOOLS)
    if (readTool(target.steamapps, appId) === undefined)
      return yield* failed(`tool ${appId} is not installed`);
  // Установка могла сменить сборку в библиотеке, пока шло копирование.
  for (const { appId } of copies) {
    const source = sources.get(appId as (typeof COPIED_TOOLS)[number]);
    if (
      !sameTool(source, newestCopy(config, appId)) ||
      !sameTool(source, readTool(target.steamapps, appId))
    )
      return yield* failed(`tool ${appId} changed during the copy`);
  }
  const builds = buildsOf(target.steamapps);
  if (active !== undefined && builds === buildsOf(active.steamapps))
    return "current" as const;
  yield* Effect.try({
    try: () => {
      const file = join(toolsRoot(config), TOOLS_ACTIVE_FILE);
      writeFileSync(`${file}.tmp`, slot);
      renameSync(`${file}.tmp`, file);
    },
    catch: failed,
  });
  yield* Effect.logInfo("Steam tools updated", { slot, builds });
  return "updated" as const;
}).pipe(
  Effect.catchTag("SteamToolsRefreshFailed", (error) =>
    Effect.logWarning("Updating Steam tools failed", {
      error: error.error,
    }).pipe(Effect.as<RefreshOutcome>("failed")),
  ),
);

/** Игры, у которых шаблон префикса уже есть. */
export const templatedApps = (
  config: AgentConfigValues,
): ReadonlyArray<number> => {
  try {
    return readdirSync(join(localSteamapps(config), "compatdata"))
      .filter((name) => /^[1-9]\d{0,9}$/.test(name))
      .map(Number)
      .filter((appId) => !NOT_GAMES.has(appId));
  } catch {
    return [];
  }
};

/**
 * Шаблоны собраны прежней сборкой Proton: со свежей он обновлял бы префикс на каждом запуске.
 * Возвращает `false`, если помешала сессия, — остальное доделает следующая проверка.
 */
const refreshTemplates = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const templates = yield* PrefixTemplates;
  for (const appId of templatedApps(config)) {
    const busy = yield* workerBusy.pipe(Effect.orElseSucceed(() => true));
    if (busy) return false;
    if ((yield* templates.ensure(appId)) === "deferred") return false;
  }
  return true;
});

/** Супервизор при старте убирает всех помощников, поэтому слой собирается после него. */
export const steamToolsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* AgentConfig;
    if (!config.roles.includes("worker")) return;
    yield* Effect.gen(function* () {
      const outcome = yield* refreshTools;
      // Без места слот прежний, но шаблоны должны соответствовать и ему.
      const settled =
        outcome === "busy" || outcome === "failed"
          ? false
          : yield* refreshTemplates;
      // Установка игры могла принести новый рантайм или redist: ждать часа незачем.
      const checks = settled
        ? Duration.toMillis(TOOLS_REFRESH_EVERY) /
          Duration.toMillis(TOOLS_RETRY_EVERY)
        : 1;
      for (let check = 0; check < checks; check++) {
        yield* Effect.sleep(TOOLS_RETRY_EVERY);
        if (outcome !== "no-space" && copiesOutdated(config)) break;
      }
    }).pipe(
      Effect.repeat(Schedule.forever),
      Effect.delay(TOOLS_FIRST_CHECK),
      Effect.forkScoped,
    );
  }),
);
