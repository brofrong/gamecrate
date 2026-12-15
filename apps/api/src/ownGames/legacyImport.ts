// Перенос карточек из старых `games/<slug>/game.json` и картинок `site/` в базу и S3 при старте
// api. Игра с обложкой в базе уже перенесена (или заведена в админке) и не трогается; публикацию
// и текущую версию импорт не меняет.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Db, gameRequirements, games, ownGames } from "@cg/db";
import { OwnGameManifest } from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { imageKey, PackageStore } from "./PackageStore";

const decodeManifest = Schema.decodeUnknownSync(OwnGameManifest);

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Любая ошибка манифеста — исключение с путём к файлу: api с таким каталогом не стартует. */
export const loadOwnGameManifests = (
  dir: string,
): ReadonlyArray<OwnGameManifest> => {
  const manifests: Array<OwnGameManifest> = [];
  const fileByAppId = new Map<number, string>();
  const fileBySlug = new Map<string, string>();
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
  for (const name of names) {
    const file = join(dir, name, "game.json");
    if (!existsSync(file)) continue;
    let manifest: OwnGameManifest;
    try {
      manifest = decodeManifest(JSON.parse(readFileSync(file, "utf8")));
    } catch (error) {
      throw new Error(`${file}: ${messageOf(error)}`, { cause: error });
    }
    if (manifest.slug !== name)
      throw new Error(
        `${file}: slug "${manifest.slug}" не совпадает с именем каталога "${name}"`,
      );
    const sameAppId = fileByAppId.get(manifest.appId);
    if (sameAppId !== undefined)
      throw new Error(
        `${file}: appId ${manifest.appId} уже занят в ${sameAppId}`,
      );
    const sameSlug = fileBySlug.get(manifest.slug);
    if (sameSlug !== undefined)
      throw new Error(
        `${file}: slug "${manifest.slug}" уже занят в ${sameSlug}`,
      );
    fileByAppId.set(manifest.appId, file);
    fileBySlug.set(manifest.slug, file);
    manifests.push(manifest);
  }
  return manifests;
};

const importOne = (dir: string, manifest: OwnGameManifest) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const store = yield* PackageStore;
    const [existing] = yield* db
      .select({ cover: ownGames.cover })
      .from(ownGames)
      .where(eq(ownGames.appId, manifest.appId));
    if (existing !== undefined && existing.cover !== null) return false;

    const site = join(dir, manifest.slug, "site");
    // Картинки — до строк базы: обложка в базе значит «перенесено», и сбой загрузки не
    // должен оставить карточку со ссылками на файлы, которых нет.
    const upload = (name: string) =>
      Effect.gen(function* () {
        const bytes = yield* Effect.promise(() =>
          Bun.file(join(site, name)).bytes(),
        );
        const sha256 = new Bun.CryptoHasher("sha256")
          .update(bytes)
          .digest("hex");
        const key = imageKey(manifest.appId, sha256);
        yield* store.putObject(key, bytes, "image/jpeg");
        return key.slice(key.lastIndexOf("/") + 1);
      });
    const cover = yield* upload("cover.jpg");
    const header = yield* upload("header.jpg");
    const hero = yield* upload("hero.jpg");
    const screenshots = yield* Effect.forEach(
      manifest.site.screenshots,
      upload,
    );
    const card = {
      description: manifest.site.description,
      controls: [...manifest.site.controls],
      source: manifest.site.source,
      cover,
      header,
      hero,
      screenshots,
    };

    yield* db.transaction(() =>
      Effect.gen(function* () {
        yield* db
          .insert(games)
          .values({ appId: manifest.appId, name: manifest.name })
          .onConflictDoUpdate({
            target: games.appId,
            set: { name: manifest.name },
          });
        yield* db
          .insert(ownGames)
          .values({
            appId: manifest.appId,
            slug: manifest.slug,
            version: manifest.version,
            ...card,
          })
          .onConflictDoUpdate({ target: ownGames.appId, set: card });
        yield* db
          .insert(gameRequirements)
          .values({ appId: manifest.appId, ...manifest.requirements })
          .onConflictDoNothing();
      }),
    );
    return true;
  });

/**
 * Без ключей S3 картинки положить некуда: импорт пропускается до следующего старта.
 * Сбой S3 или базы — дефект, api не стартует, как раньше с битым каталогом.
 */
export const importLegacyOwnGames = (
  dir: string,
): Effect.Effect<void, never, Db | PackageStore> =>
  Effect.gen(function* () {
    const store = yield* PackageStore;
    if (!existsSync(dir)) return;
    const manifests = loadOwnGameManifests(dir);
    if (manifests.length === 0) return;
    if (!store.configured)
      return yield* Effect.logWarning(
        "Own games import skipped: OWN_GAMES_S3_* is not set",
        { games: manifests.map((manifest) => manifest.slug) },
      );
    const imported: Array<string> = [];
    for (const manifest of manifests)
      if (yield* importOne(dir, manifest)) imported.push(manifest.slug);
    if (imported.length > 0)
      yield* Effect.logInfo("Own games imported", { games: imported });
  }).pipe(Effect.orDie);
