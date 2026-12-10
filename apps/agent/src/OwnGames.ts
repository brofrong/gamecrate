// Пакеты собирает deploy/add-game.sh. Недособранная версия лежит в
// `.build-<version>`: такое имя не проходит схему `OwnGameVersion`, отдельный
// фильтр не нужен.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { type OwnGamePackage, OwnGameSlug, OwnGameVersion } from "@cg/rpc";
import { Schema } from "effect";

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

export const scanOwnGames = (gamesDir: string): Array<OwnGamePackage> => {
  const packages: Array<OwnGamePackage> = [];
  for (const slug of subdirNames(gamesDir)) {
    if (!Schema.is(OwnGameSlug)(slug)) continue;
    for (const version of subdirNames(join(gamesDir, slug))) {
      if (!Schema.is(OwnGameVersion)(version)) continue;
      if (!isExecutableFile(join(gamesDir, slug, version, "run"))) continue;
      packages.push({ slug, version });
    }
  }
  return packages.sort(
    (a, b) =>
      a.slug.localeCompare(b.slug) || a.version.localeCompare(b.version),
  );
};
