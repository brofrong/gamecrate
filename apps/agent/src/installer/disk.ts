import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { lstat as lstatAsync, readdir as readdirAsync } from "node:fs/promises";
import { join } from "node:path";
import { Context, Effect } from "effect";
import { MANIFEST_FILE, SHARED_PART } from "../GameRemoval";
import {
  formatVdf,
  getPath,
  isInstallDir,
  parseAppManifest,
  parseVdf,
  setPath,
} from "../steam/vdf";

/**
 * Байты считаются по выделенным блокам (`blocks * 512`), а не по `size`: Steam
 * заранее растягивает файлы или создаёт разреженные, и процент прыгнул бы к 100 %.
 * Асинхронно: тот же процесс может держать живые сессии (роли worker+gamestore).
 * Ссылки не разыменовываются; нечитаемые записи пропускаются.
 */
export const downloadingBytes = (dir: string): Effect.Effect<number> =>
  Effect.promise(async () => {
    const walk = async (path: string): Promise<number> => {
      let entries;
      try {
        entries = await readdirAsync(path, { withFileTypes: true });
      } catch {
        return 0;
      }
      let total = 0;
      for (const entry of entries) {
        const full = join(path, entry.name);
        if (entry.isDirectory()) total += await walk(full);
        else if (entry.isFile()) {
          try {
            total += (await lstatAsync(full)).blocks * 512;
          } catch {
            // гонка со Steam/права — пропускаем, не валим установку
          }
        }
      }
      return total;
    };
    return walk(dir);
  });

export type DownloadingBytesShape = (dir: string) => Effect.Effect<number>;

/**
 * Сервис ради тестов, как `FreeSpace`: настоящий промис в цикле опроса рвёт цепочку
 * `Effect.sleep`, которую продвигает `TestClock.adjust`, и тест становится
 * недетерминированным.
 */
export const DownloadingBytes = Context.Reference<DownloadingBytesShape>(
  "@cg/agent/DownloadingBytes",
  { defaultValue: () => downloadingBytes },
);

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/**
 * Сумма `size` обычных файлов дерева (ссылки не разыменовываются): сверка копии в
 * хранилище с исходником. Отсутствующий путь — 0.
 */
export const treeBytes = (path: string): number => {
  const info = lstat(path);
  if (info === undefined) return 0;
  if (info.isFile()) return info.size;
  if (!info.isDirectory()) return 0;
  let total = 0;
  for (const entry of readdirSync(path)) total += treeBytes(join(path, entry));
  return total;
};

/** Ошибка `Effect.try` из-за отсутствующего каталога (`ENOENT`). */
export const isMissing = (error: unknown) => {
  const cause = (error as { cause?: unknown } | undefined)?.cause ?? error;
  return (cause as { code?: unknown } | undefined)?.code === "ENOENT";
};

export interface Promotion {
  readonly appId: number;
  /** Нужна игре, но принадлежит другому приложению ({@link SHARED_PART}). */
  readonly part: boolean;
  /** `undefined` — каталог общий с одной из предыдущих частей: он уже переносится. */
  readonly dir: { readonly from: string; readonly to: string } | undefined;
  readonly manifest: { readonly from: string; readonly to: string };
}

export interface PromotionPlan {
  /** Новые приложения: каталог и манифест из upper в библиотеку. */
  readonly moves: ReadonlyArray<Promotion>;
  /** Приложения, чей манифест уже в библиотеке: не трогаются. */
  readonly existing: ReadonlyArray<number>;
}

/**
 * Overlay уже размонтирован. Переносится только обычный `appmanifest_<id>.acf` со
 * `StateFlags 4` и тем же `appid` вместе с обычным каталогом `common/<installdir>`,
 * если в библиотеке нет ни того, ни другого. Всё прочее (`compatdata`, `workshop`,
 * `shadercache`, обновления игр библиотеки, ссылки, whiteout-устройства) остаётся.
 *
 * Части чужих приложений (Episode One и Two у Half-Life 2) переносятся тоже: без них
 * Steam качал бы их заново в каждой сессии. Каталог у нескольких частей бывает общий.
 * Игра, поставленная сама, заменяет в библиотеке свою же часть.
 */
export const planPromotion = (
  upper: string,
  lower: string,
  /** Рантаймы хранилища и слота: их файлы в upper — копии при записи, не установка. */
  shadowed: ReadonlySet<number> = new Set(),
): PromotionPlan => {
  const moves: Array<Promotion> = [];
  const existing: Array<number> = [];
  /** Каталог → переносит ли его часть. */
  const dirs = new Map<string, boolean>();
  const entries = readdirSync(upper, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const match = MANIFEST_FILE.exec(entry.name);
    if (match === null) continue;
    const appId = Number(match[1]);
    const target = join(lower, entry.name);
    const fields = entry.isFile()
      ? parseAppManifest(readFileSync(join(upper, entry.name), "utf8"))
      : undefined;
    const replacesPart =
      fields?.StateFlags === "4" &&
      lstat(target)?.isFile() === true &&
      parseAppManifest(readFileSync(target, "utf8"))?.StateFlags ===
        SHARED_PART;
    if (shadowed.has(appId) || (lstat(target) !== undefined && !replacesPart)) {
      existing.push(appId);
      continue;
    }
    const part = fields?.StateFlags === SHARED_PART;
    if (
      fields === undefined ||
      fields.appid !== match[1] ||
      (fields.StateFlags !== "4" && !part)
    )
      continue;
    const installDir = fields.installdir;
    if (!isInstallDir(installDir)) continue;
    const shared = dirs.get(installDir);
    if (shared !== undefined && !(shared && part)) continue;
    const from = join(upper, "common", installDir);
    const to = join(lower, "common", installDir);
    if (lstat(from)?.isDirectory() !== true || lstat(to) !== undefined)
      continue;
    dirs.set(installDir, part);
    moves.push({
      appId,
      part,
      dir: shared === undefined ? { from, to } : undefined,
      manifest: { from: join(upper, entry.name), to: target },
    });
  }
  return { moves, existing };
};

const UPDATE_BEHAVIOR = ["AppState", "AutoUpdateBehavior"];
const UPDATE_ON_LAUNCH = "1";
/** Их версии ведёт `SteamTools`, а «запуска», по которому Steam их обновил бы, у них нет. */
const RUNTIME_DIR = /^(SteamLinuxRuntime|Proton|Steamworks Shared$)/;

/**
 * Без этого Steam в каждом новом контейнере первым делом качает обновления чужих игр
 * библиотеки: установка ждёт их в очереди, а скачанное пропадает вместе со слоем.
 * `false` — менять нечего. `fsync` до `rename`: пустой после сбоя питания манифест — это
 * пропавшая из библиотеки игра.
 */
const updateOnLaunch = (manifest: string): boolean => {
  const vdf = parseVdf(readFileSync(manifest, "utf8"));
  const installDir = getPath(vdf, ["AppState", "installdir"]);
  if (
    vdf === undefined ||
    typeof installDir !== "string" ||
    RUNTIME_DIR.test(installDir) ||
    getPath(vdf, UPDATE_BEHAVIOR) === UPDATE_ON_LAUNCH
  )
    return false;
  const file = openSync(
    `${manifest}.tmp`,
    "w",
    lstatSync(manifest).mode & 0o777,
  );
  try {
    writeFileSync(
      file,
      formatVdf(setPath(vdf, UPDATE_BEHAVIOR, UPDATE_ON_LAUNCH)),
    );
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(`${manifest}.tmp`, manifest);
  return true;
};

/** Игры, уже лежащие в библиотеке; возвращает изменённые. */
export const updateLibraryOnLaunch = (
  steamapps: string,
): ReadonlyArray<number> => {
  if (lstat(steamapps) === undefined) return [];
  return readdirSync(steamapps, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .flatMap((entry) => {
      const match = MANIFEST_FILE.exec(entry.name);
      return match !== null && updateOnLaunch(join(steamapps, entry.name))
        ? [Number(match[1])]
        : [];
    })
    .sort((a, b) => a - b);
};

/**
 * Перенос `rename` (upper и библиотека на одной ФС): каталог раньше манифеста —
 * Steam не увидит в библиотеке «установленную» игру без файлов.
 */
export const applyPromotion = (plan: PromotionPlan, lower: string) => {
  if (plan.moves.length > 0)
    mkdirSync(join(lower, "common"), { recursive: true });
  for (const move of plan.moves) {
    updateOnLaunch(move.manifest.from);
    if (move.dir !== undefined) renameSync(move.dir.from, move.dir.to);
    renameSync(move.manifest.from, move.manifest.to);
  }
};
