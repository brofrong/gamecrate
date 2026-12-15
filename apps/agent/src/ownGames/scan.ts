// Пакеты собирают deploy/add-game.sh и раскладка. Недособранные лежат в
// `.build-<version>`, `.place-<id>` и `own-games/.staging/<id>`: такие имена не
// проходят схемы `OwnGameSlug`/`OwnGameVersion`, отдельный фильтр не нужен.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { type OwnGamePackage, OwnGameSlug, OwnGameVersion } from "@cg/rpc";
import { Effect, Schema } from "effect";
import type { ShareCommandShape, ShareError } from "../SharedLibrary";

/** Монтируется только для чтения. */
export const OWN_GAME_MOUNT = "/opt/cg-game";

export const OWN_GAME_RUN = `${OWN_GAME_MOUNT}/run`;

/** Значение — `<slug>/<version>`. */
export const OWN_GAME_LABEL = "cg.own-game";

export const ownGameDir = (gamesDir: string, pkg: OwnGamePackage): string =>
  join(gamesDir, pkg.slug, pkg.version);

const subdirNames = (dir: string): Array<string> => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

const isExecutableFile = (path: string): boolean => {
  try {
    const info = statSync(path);
    return info.isFile() && (info.mode & 0o111) !== 0;
  } catch {
    return false;
  }
};

const isSlug = Schema.is(OwnGameSlug);
const isVersion = Schema.is(OwnGameVersion);

export const SHARED_OWN_GAMES = "own-games";

export const sharedOwnGameDir = (
  sharedDir: string,
  pkg: OwnGamePackage,
): string => join(sharedDir, SHARED_OWN_GAMES, pkg.slug, pkg.version);

const byPackage = (a: OwnGamePackage, b: OwnGamePackage) =>
  a.slug.localeCompare(b.slug) || a.version.localeCompare(b.version);

/** Пакет и на диске, и в общей библиотеке — один элемент. */
export const mergeOwnGames = (
  ...lists: ReadonlyArray<ReadonlyArray<OwnGamePackage>>
): Array<OwnGamePackage> => {
  const unique = new Map<string, OwnGamePackage>();
  for (const pkg of lists.flat()) unique.set(`${pkg.slug}/${pkg.version}`, pkg);
  return [...unique.values()].sort(byPackage);
};

export const scanOwnGames = (gamesDir: string): Array<OwnGamePackage> => {
  const packages: Array<OwnGamePackage> = [];
  for (const slug of subdirNames(gamesDir)) {
    if (!isSlug(slug)) continue;
    for (const version of subdirNames(join(gamesDir, slug))) {
      if (!isVersion(version)) continue;
      if (!isExecutableFile(join(gamesDir, slug, version, "run"))) continue;
      packages.push({ slug, version });
    }
  }
  return packages.sort(byPackage);
};

/** Посторонний файл с именем-slug или версией: ФС ответила, просто это не пакет. */
const notADir = <A>(probe: Effect.Effect<A, ShareError>, fallback: A) =>
  probe.pipe(
    Effect.catchIf(
      (error) => error.code === "ENOTDIR",
      () => Effect.succeed(fallback),
    ),
  );

/**
 * Только через `ShareCommand`: хранилище — NFS `hard`, синхронный вызов на нём
 * остановил бы агент. Первый сбой (там это обычно брошенный по таймауту вызов,
 * который висит в ядре дальше) обрывает скан целиком: иначе на каждый следующий
 * каталог повис бы ещё один. Исполняемость `run` не проверяется: раскладка пишет
 * его исполняемым до переименования.
 */
export const scanSharedOwnGames = (
  share: ShareCommandShape,
  sharedDir: string,
): Effect.Effect<ReadonlyArray<OwnGamePackage>> =>
  Effect.gen(function* () {
    const root = join(sharedDir, SHARED_OWN_GAMES);
    const packages: Array<OwnGamePackage> = [];
    for (const slug of yield* share.list(root)) {
      if (!isSlug(slug)) continue;
      const versions = yield* notADir(share.list(join(root, slug)), []);
      for (const version of versions) {
        if (!isVersion(version)) continue;
        const run = join(root, slug, version, "run");
        if (yield* notADir(share.exists(run), false))
          packages.push({ slug, version });
      }
    }
    return packages.sort(byPackage);
  }).pipe(
    // Пустой список прячет все общие пакеты сервера: без лога причину не найти.
    Effect.catch((error) =>
      Effect.logWarning("Scanning shared own games failed", {
        error: error.message,
      }).pipe(Effect.as([])),
    ),
  );
