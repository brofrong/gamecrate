// Копии шаблонов префикса на SCRATCH_DIR. Префикс — тысячи мелких файлов и ссылок: пока их
// метаданные читаются с медленного диска библиотеки, Wine стартует не секунды, а десятки секунд.
// Источник правды — шаблон в библиотеке; копия привязана к его метке и под сессиями не меняется.
//
// Как и у слотов инструментов, под копией лежит `mask` с whiteout: иначе overlay сливал бы её
// каталоги с библиотечными и всё равно ходил бы за ними на медленный диск.
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  utimesSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Context, Data, Duration, Effect } from "effect";
import { AgentConfig, type AgentConfigValues } from "./config";
import { FreeSpace } from "./DiskSpace";
import { type ContainerSpec, DockerClient } from "./DockerClient";
import { helperSpec, runHelper } from "./Helper";
import {
  activeTools,
  localSteamapps,
  TOOLS_LABEL,
  toolsRoot,
} from "./toolsSlots";

/** Первая строка — сборка Proton, вторая — поставленные redist (если есть). */
export const TEMPLATE_MARKER = "cg-template";
/** На томах сессии: под ними копия занята. */
export const PREFIX_LABEL = "cg.prefix";
/** С точкой: уборка слоёв сессий в `SCRATCH_DIR` такого имени не видит. */
const PREFIXES_DIR = ".prefixes";
/** Префикс — ~300 МБ, но у игр на одном Proton почти всё общее и лежит ссылками. */
const MAX_PREFIXES = 12;
/** Сверх `MIN_FREE_GB`: копии не должны съесть место, без которого сессия не стартует. */
const RESERVE_GB = 1;
const GiB = 1024 ** 3;
/** Тома сессии появляются чуть позже выбора копии. */
const JUST_USED = Duration.minutes(5);

export interface PrefixLayers {
  readonly entry: string;
  readonly top: string;
  readonly mask: string;
}

class CacheFailed extends Data.TaggedError("PrefixCacheFailed")<{
  readonly error: string;
}> {}

const failed = (cause: unknown) =>
  new CacheFailed({
    error: cause instanceof Error ? cause.message : String(cause),
  });

export const templateDir = (config: AgentConfigValues, appId: number) =>
  join(config.libraryDir, "steamapps", "compatdata", String(appId));

export const prefixesRoot = (config: AgentConfigValues) =>
  join(config.scratchDir, PREFIXES_DIR);

/** Имя копии нынешнего шаблона; шаблона нет — `undefined`. */
const entryOf = (config: AgentConfigValues, appId: number) => {
  try {
    const marker = readFileSync(
      join(templateDir(config, appId), TEMPLATE_MARKER),
    );
    return `${appId}-${createHash("sha256").update(marker).digest("hex").slice(0, 12)}`;
  } catch {
    return undefined;
  }
};

const isDirectory = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

export const cachedPrefix = (
  config: AgentConfigValues,
  appId: number,
): PrefixLayers | undefined => {
  const entry = entryOf(config, appId);
  if (entry === undefined) return undefined;
  const dir = join(prefixesRoot(config), entry);
  if (!isDirectory(dir)) return undefined;
  return { entry, top: join(dir, "top"), mask: join(dir, "mask") };
};

/** Копию берёт сессия: вытесняются давно не нужные. */
export const touchPrefix = (config: AgentConfigValues, layers: PrefixLayers) =>
  Effect.try(() => {
    const now = new Date();
    utimesSync(join(prefixesRoot(config), layers.entry), now, now);
  }).pipe(Effect.ignore);

/**
 * Одинаковые файлы — жёсткими ссылками на уже лежащие копии: нижний слой никто не пишет. Каталог
 * появляется под своим именем целиком и уже на диске.
 */
const COPY_SCRIPT = `set -euo pipefail
cd /to
rm -rf .new
new="/to/.new/top/compatdata/$APP"
mkdir -p "$new" .new/mask/compatdata
cp -a /from/. "$new/"
cd "$new"
find . -type f -size +16k -print0 | while IFS= read -r -d '' file; do
  for other in /to/[0-9]*/top/compatdata/*; do
    if cmp -s "$file" "$other/$file"; then ln -f "$other/$file" "$file"; break; fi
  done
done
mknod "/to/.new/mask/compatdata/$APP" c 0 0
sync -f /to
mv /to/.new "/to/$ENTRY"
`;

export const prefixCopySpec = (
  config: AgentConfigValues,
  appId: number,
  entry: string,
): ContainerSpec =>
  helperSpec(config, {
    name: "cg-prefix-cache",
    kind: "prefix-cache",
    user: "1000",
    binds: [
      `${templateDir(config, appId)}:/from:ro`,
      `${prefixesRoot(config)}:/to`,
    ],
    env: { APP: String(appId), ENTRY: entry },
    entrypoint: ["bash", "-c", COPY_SCRIPT],
  });

const listEntries = (config: AgentConfigValues) => {
  const root = prefixesRoot(config);
  try {
    return readdirSync(root)
      .filter((name) => /^\d+-[0-9a-f]{12}$/.test(name))
      .map((name) => ({ name, usedAt: lstatSync(join(root, name)).mtimeMs }))
      .sort((a, b) => a.usedAt - b.usedAt);
  } catch {
    return [];
  }
};

const labelsInUse = (label: string) =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const volumes = yield* docker.listVolumes(label);
    return new Set(volumes.map((volume) => volume.labels[label]));
  }).pipe(Effect.mapError(failed));

const sessionRunning = Effect.gen(function* () {
  const docker = yield* DockerClient;
  const sessions = yield* docker.listByLabel("cg.session");
  return sessions.some((container) => container.running);
}).pipe(Effect.mapError(failed));

/** Сначала переименование: недоудалённая копия под своим именем выглядела бы целой. */
const removeDir = (path: string, trash: string) =>
  Effect.tryPromise({
    try: async () => {
      await rm(trash, { recursive: true, force: true });
      renameSync(path, trash);
      await rm(trash, { recursive: true, force: true });
    },
    catch: failed,
  });

const unusedEntries = Effect.gen(function* () {
  const entries = listEntries(yield* AgentConfig);
  if (entries.length === 0) return [];
  const inUse = yield* labelsInUse(PREFIX_LABEL);
  const recent = Date.now() - Duration.toMillis(JUST_USED);
  return entries.filter(
    ({ name, usedAt }) => !inUse.has(name) && usedAt < recent,
  );
});

const removeEntry = (config: AgentConfigValues, name: string) =>
  removeDir(
    join(prefixesRoot(config), name),
    join(prefixesRoot(config), ".old"),
  );

const freeBytes = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const freeSpace = yield* FreeSpace;
  return yield* freeSpace(config.scratchDir).pipe(Effect.mapError(failed));
});

const logFailure = <A, R>(effect: Effect.Effect<A, CacheFailed, R>) =>
  effect.pipe(
    Effect.catchTag("PrefixCacheFailed", (error) =>
      Effect.logWarning("Prefix cache failed", { error: error.error }),
    ),
  );

/** Библиотека на той же ФС: копия ничего не ускорит. Тесты подменяют. */
export const SameDisk = Context.Reference<
  (config: AgentConfigValues) => boolean
>("@cg/agent/PrefixCacheSameDisk", {
  defaultValue: () => (config) =>
    lstatSync(localSteamapps(config)).dev === lstatSync(config.scratchDir).dev,
});

/**
 * Не параллельно самой себе. Никогда не падает: без копии сессия читает шаблон из библиотеки.
 * `played` — в игру только что играли: лишь ради неё вытесняются чужие копии, иначе обход всех
 * шаблонов раз в час гонял бы их по кругу.
 */
export const cachePrefix = (appId: number, played: boolean) =>
  Effect.gen(function* () {
    const config = yield* AgentConfig;
    const sameDisk = yield* SameDisk;
    const entry = entryOf(config, appId);
    if (
      entry === undefined ||
      isDirectory(join(prefixesRoot(config), entry)) ||
      (yield* Effect.try({ try: () => sameDisk(config), catch: failed }))
    )
      return;
    // Копирование читает тот же медленный диск, что и запускающаяся игра.
    if (!played && (yield* sessionRunning)) return;
    const unused = [...(yield* unusedEntries)];
    // Шаблон пересобран или игра удалена.
    for (const stale of unused.filter(
      ({ name }) => name !== entryOf(config, Number(name.split("-")[0])),
    )) {
      yield* removeEntry(config, stale.name);
      unused.splice(unused.indexOf(stale), 1);
    }
    const needed = (config.minFreeGb + RESERVE_GB) * GiB;
    while (
      listEntries(config).length >= MAX_PREFIXES ||
      (yield* freeBytes) < needed
    ) {
      const oldest = played ? unused.shift() : undefined;
      if (oldest === undefined) {
        yield* Effect.logInfo("No space for a local prefix copy", { appId });
        return;
      }
      yield* removeEntry(config, oldest.name);
    }
    yield* Effect.try({
      try: () => mkdirSync(prefixesRoot(config), { recursive: true }),
      catch: failed,
    });
    yield* runHelper(prefixCopySpec(config, appId, entry), Effect.void).pipe(
      Effect.mapError(failed),
    );
    yield* Effect.logInfo("Prefix template cached", { appId, entry });
  }).pipe(logFailure);

/** Сессии не хватает места: копии и запасной слот инструментов — лишь ускорение, их не жалко. */
export const dropLocalCaches = Effect.gen(function* () {
  const config = yield* AgentConfig;
  for (const { name } of yield* unusedEntries) yield* removeEntry(config, name);
  const active = activeTools(config);
  if (active === undefined) return;
  const spare = active.slot === "a" ? "b" : "a";
  const root = toolsRoot(config);
  if (
    isDirectory(join(root, spare)) &&
    !(yield* labelsInUse(TOOLS_LABEL)).has(spare)
  )
    yield* removeDir(join(root, spare), join(root, ".old"));
  yield* Effect.logInfo("Local caches dropped to free disk space");
}).pipe(logFailure);
