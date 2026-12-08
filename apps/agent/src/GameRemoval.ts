// Удаление игры из общей библиотеки (роль gamestore, команда `DeleteGame`) и
// список библиотеки для снимка `WorkerStats`. Игра уходит из `steamapps`
// переносом `rename` в корзину `<LIBRARY_DIR>/.trash` (та же ФС, мгновенно;
// вне `steamapps` — сессии её не видят), корзина затем чистится: `fs.rm` от
// uid 1000, а что агенту удалить не дали — помощником от root.
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { LibraryApp } from "@cg/rpc";
import { Data, Effect } from "effect";
import { AgentConfig } from "./config";
import type { DockerClient } from "./DockerClient";
import { helperSpec, runHelper } from "./Helper";
import { isInstallDir, parseAppManifest } from "./steam/vdf";

/** Корзина удалённых игр: `<LIBRARY_DIR>/.trash`. */
export const TRASH_DIR = ".trash";

/** Помощник от root, дочищающий корзину. */
export const TRASH_HELPER = "cg-delete-game";

/** Манифест приложения в `steamapps`: `appmanifest_<id>.acf`. */
export const MANIFEST_FILE = /^appmanifest_([1-9]\d{0,9})\.acf$/;

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** Поля манифеста; файла нет, это не файл или он не разбирается — `undefined`. */
const readManifest = (path: string) => {
  try {
    return parseAppManifest(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};

/**
 * Приложения библиотеки по `appmanifest_<id>.acf` в `steamapps` (по `appId`):
 * `appid` манифеста (должен совпадать с именем файла), `name`, `SizeOnDisk`
 * (нет или не число — 0). Битые манифесты и не-файлы пропускаются; каталога
 * нет — пустой список.
 */
export const scanLibrary = (steamapps: string): Array<LibraryApp> => {
  let entries;
  try {
    entries = readdirSync(steamapps, { withFileTypes: true });
  } catch {
    return [];
  }
  const apps: Array<LibraryApp> = [];
  for (const entry of entries) {
    const match = MANIFEST_FILE.exec(entry.name);
    if (match === null || !entry.isFile()) continue;
    const fields = readManifest(join(steamapps, entry.name));
    if (fields === undefined || fields.appid !== match[1]) continue;
    const size = fields.SizeOnDisk;
    apps.push({
      appId: Number(match[1]),
      name: fields.name ?? "",
      sizeBytes:
        size !== undefined && /^\d{1,15}$/.test(size) ? Number(size) : 0,
    });
  }
  return apps.sort((a, b) => a.appId - b.appId);
};

export interface RemovalPlan {
  /** `steamapps/appmanifest_<appId>.acf`. */
  readonly manifest: string;
  /**
   * Существующие `common/<installdir>`, `compatdata/<appId>` (шаблон
   * префикса Proton — `PrefixTemplate.ts`, он не общий между играми) и
   * `shadercache/<appId>`.
   */
  readonly dirs: ReadonlyArray<string>;
}

/**
 * `installdir` других манифестов `steamapps` (кроме `appId`) — демки,
 * саундтреки и выделенные сервера нередко ставятся Steam в тот же
 * `common/<installdir>`, что и основная игра (отдельный `appmanifest_*.acf`,
 * общий каталог). Битые манифесты пропускаются, как в `scanLibrary`.
 */
const othersInstallDirs = (steamapps: string, appId: number): Set<string> => {
  let entries;
  try {
    entries = readdirSync(steamapps, { withFileTypes: true });
  } catch {
    return new Set();
  }
  const dirs = new Set<string>();
  for (const entry of entries) {
    const match = MANIFEST_FILE.exec(entry.name);
    if (match === null || !entry.isFile() || Number(match[1]) === appId)
      continue;
    const installDir = readManifest(join(steamapps, entry.name))?.installdir;
    if (isInstallDir(installDir)) dirs.add(installDir);
  }
  return dirs;
};

/**
 * Что убрать из библиотеки для `appId`: манифест и существующие каталоги
 * `common/<installdir>` (только если `installdir` — один компонент пути и на
 * него не ссылается другой манифест `steamapps` — общий каталог демки,
 * саундтрека или выделенного сервера не трогаем), `compatdata/<appId>`
 * (шаблон префикса Proton — он не общий, ключ по `appId`) и
 * `shadercache/<appId>`. Манифеста нет — `undefined` (игры уже нет).
 */
export const planRemoval = (
  steamapps: string,
  appId: number,
): RemovalPlan | undefined => {
  const manifest = join(steamapps, `appmanifest_${appId}.acf`);
  if (lstat(manifest) === undefined) return undefined;
  const installDir = readManifest(manifest)?.installdir;
  const shared = isInstallDir(installDir)
    ? othersInstallDirs(steamapps, appId).has(installDir)
    : false;
  const candidates = [
    ...(isInstallDir(installDir) && !shared
      ? [join(steamapps, "common", installDir)]
      : []),
    join(steamapps, "compatdata", String(appId)),
    join(steamapps, "shadercache", String(appId)),
  ];
  return {
    manifest,
    dirs: candidates.filter((dir) => lstat(dir) !== undefined),
  };
};

/**
 * Что убрать из библиотеки для EGS-игры `appId` (`findEgsGame` уже нашёл её
 * каталог по `appId`, Legendary сам ничего не знает про общий id): сам
 * каталог игры (вместо `steamapps/appmanifest_<id>.acf` у Steam) и
 * `compatdata/<appId>`, если есть (шаблон префикса Proton — общий со Steam
 * ключ по `appId`). `moveToTrash` берёт имя записи корзины из базового имени
 * `manifest` через `MANIFEST_FILE` — для каталога EGS-игры оно не совпадает,
 * запись в корзине получит имя `app-<stamp>` вместо `<appId>-<stamp>`
 * (решено этого не чинить ради отдельного формата: см. отчёт Task 4).
 */
export const planEgsRemoval = (
  steamapps: string,
  appId: number,
  gameDir: string,
): RemovalPlan => {
  const compat = join(steamapps, "compatdata", String(appId));
  return { manifest: gameDir, dirs: lstat(compat) !== undefined ? [compat] : [] };
};

/**
 * Перенос в корзину не удался. `restored` — всё уже перенесённое возвращено в
 * `steamapps` (игра на месте, как до команды); `false` — возврат тоже не
 * удался, и манифест остался в корзине (Steam игру больше не видит).
 */
export class TrashMoveError extends Data.TaggedError("TrashMoveError")<{
  readonly message: string;
  readonly restored: boolean;
}> {}

/**
 * Переносит план `rename` в корзину: манифест первым (Steam сразу перестаёт
 * считать игру установленной), затем каталоги — каждый в свой
 * `<LIBRARY_DIR>/.trash/<appId>-<stamp>[-<n>]` (первое свободное имя).
 * Возвращает пути в корзине по порядку переноса.
 *
 * Сбой `rename` — откат и `TrashMoveError`: перенесённые каталоги
 * возвращаются в обратном порядке, манифест — последним и только если все
 * каталоги вернулись (иначе Steam счёл бы установленной игру без файлов).
 * `rename` подменяют тесты.
 */
export const moveToTrash = (
  plan: RemovalPlan,
  libraryDir: string,
  stamp: string,
  rename: (from: string, to: string) => void = renameSync,
): Array<string> => {
  const trash = join(libraryDir, TRASH_DIR);
  mkdirSync(trash, { recursive: true });
  const appId = MANIFEST_FILE.exec(basename(plan.manifest))?.[1] ?? "app";
  const base = `${appId}-${stamp}`;
  const moved: Array<{ readonly from: string; readonly to: string }> = [];
  let n = 0;
  for (const from of [plan.manifest, ...plan.dirs]) {
    let to = join(trash, base);
    while (lstat(to) !== undefined) to = join(trash, `${base}-${++n}`);
    try {
      rename(from, to);
    } catch (error) {
      const message = removalError(error).message;
      try {
        for (const move of moved.toReversed()) rename(move.to, move.from);
      } catch (rollback) {
        throw new TrashMoveError({
          message: `${message}; restore failed: ${removalError(rollback).message}`,
          restored: false,
        });
      }
      throw new TrashMoveError({ message, restored: true });
    }
    moved.push({ from, to });
  }
  return moved.map((move) => move.to);
};

/** Игру не удалось перенести в корзину или корзину — очистить. */
export class GameRemovalError extends Data.TaggedError("GameRemovalError")<{
  readonly message: string;
}> {}

/** Ошибка файловой системы (или Docker) — `GameRemovalError` с её текстом. */
export const removalError = (error: unknown) =>
  new GameRemovalError({
    message: error instanceof Error ? error.message : String(error),
  });

const codeOf = (error: unknown) =>
  (error as { code?: unknown } | undefined)?.code;

/**
 * Агенту (uid 1000) не дали удалить: каталог от root или без прав записи.
 * `ENOTEMPTY` — тоже: рекурсивный `fs.rm` Bun молча пропускает вложенную
 * запись, которую не смог удалить (`EACCES`), и падает уже на `rmdir` её
 * родителя (проверено на Bun 1.4).
 */
const isAccessDenied = (error: unknown) =>
  codeOf(error) === "EACCES" ||
  codeOf(error) === "EPERM" ||
  codeOf(error) === "ENOTEMPTY";

/**
 * Очищает корзину: каждую запись — `fs.rm` (асинхронно: удаление игры на
 * десятки ГБ не должно блокировать event loop агента с живыми сессиями), а
 * записи, где агенту отказано в доступе, — одним помощником от root (`rm -rf`,
 * bind самой корзины: её записи — не точки монтирования). Корзины нет — ничего.
 */
export const emptyTrash: Effect.Effect<
  void,
  GameRemovalError,
  AgentConfig | DockerClient
> = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const trash = join(config.libraryDir, TRASH_DIR);
  const names = yield* Effect.tryPromise({
    try: () => readdir(trash),
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      codeOf(error) === "ENOENT"
        ? Effect.succeed<Array<string>>([])
        : Effect.fail(removalError(error)),
    ),
  );
  const denied: Array<string> = [];
  for (const name of names.sort()) {
    const path = join(trash, name);
    yield* Effect.tryPromise({
      try: () => rm(path, { recursive: true, force: true }),
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) =>
        isAccessDenied(error)
          ? Effect.sync(() => void denied.push(path))
          : Effect.fail(removalError(error)),
      ),
    );
  }
  if (denied.length === 0) return;
  yield* Effect.logInfo("Removing trash entries as root", { paths: denied });
  yield* runHelper(
    helperSpec(config, {
      name: TRASH_HELPER,
      kind: "delete-game",
      user: "0",
      entrypoint: ["rm", "-rf", ...denied],
      binds: [`${trash}:${trash}`],
    }),
    Effect.void,
  ).pipe(Effect.mapError(removalError));
});
