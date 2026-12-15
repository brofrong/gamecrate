// Игры «Из ящика» в админке: карточка, создание, повтор копии, удаление. Копии раскладывает
// и убирает оркестратор: здесь только пометки в базе.
import {
  Db,
  gameRequirements,
  games,
  nextOwnAppId,
  ownGameCopies,
  ownGames,
  ownGameVersions,
  SHARED_PLACE,
} from "@cg/db";
import type {
  AdminOwnGameCopy,
  AdminOwnGameDetail,
  AdminOwnGameVersion,
  OwnGameControl,
  OwnGameImages,
  OwnGameSource,
} from "@cg/rpc";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { isUuid, violatedConstraint } from "../dbErrors";
import { ownGameCard } from "../library/OwnGamesRepo";
import { imageFileKey, PackageStore } from "./PackageStore";

const SLUG_UNIQUE_CONSTRAINT = "own_games_slug_key";

/** Требования новой игры — как у SoH, пока админ не задал свои. */
const DEFAULT_REQUIREMENTS = {
  minVramBytes: 1024 ** 3,
  minRamBytes: 2 * 1024 ** 3,
  minCpuThreads: 2,
};

const imagesOf = (card: {
  readonly cover: string | null;
  readonly header: string | null;
  readonly hero: string | null;
  readonly screenshots: ReadonlyArray<string>;
}): ReadonlyArray<string> =>
  [card.cover, card.header, card.hero, ...card.screenshots].filter(
    (file): file is string => file !== null,
  );

const placeName = (place: string): string =>
  place === SHARED_PLACE ? "Общая библиотека" : place;

export const createOwnGame = (input: {
  readonly name: string;
  readonly slug: string;
}): Effect.Effect<{ readonly appId: number } | "slugTaken", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .transaction(() =>
        Effect.gen(function* () {
          const appId = yield* nextOwnAppId();
          yield* db.insert(games).values({ appId, name: input.name });
          yield* db.insert(ownGames).values({ appId, slug: input.slug });
          yield* db
            .insert(gameRequirements)
            .values({ appId, ...DEFAULT_REQUIREMENTS });
          return { appId };
        }),
      )
      .pipe(
        Effect.catch((error) =>
          violatedConstraint(error) === SLUG_UNIQUE_CONSTRAINT
            ? Effect.succeed("slugTaken" as const)
            : Effect.die(error),
        ),
      );
  });

const versionsOf = (
  appId: number,
): Effect.Effect<
  ReadonlyArray<AdminOwnGameVersion>,
  never,
  Db | PackageStore
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const store = yield* PackageStore;
    const rows = yield* db
      .select()
      .from(ownGameVersions)
      .where(eq(ownGameVersions.appId, appId))
      .orderBy(asc(ownGameVersions.seq))
      .pipe(Effect.orDie);
    return yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const uploadedParts =
          row.state === "uploading" && row.s3UploadId !== null
            ? yield* store.listParts(row.objectKey, row.s3UploadId).pipe(
                Effect.map((parts) => parts.length),
                // загрузку могли уже убрать в S3 (уборка брошенных, гонка с закрытием): карточка открывается
                Effect.catchDefect((defect) =>
                  Effect.logWarning("own game upload parts unavailable", {
                    versionId: row.id,
                    defect: String(defect),
                  }).pipe(Effect.as(0)),
                ),
              )
            : 0;
        return {
          id: row.id,
          version: row.version,
          state: row.state,
          sizeBytes: row.sizeBytes,
          fileName: row.fileName,
          uploadedParts,
          uploadedAt: row.uploadedAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
          error: row.error,
        };
      }),
    );
  });

const copiesOf = (
  appId: number,
): Effect.Effect<ReadonlyArray<AdminOwnGameCopy>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({
        id: ownGameCopies.id,
        version: ownGameVersions.version,
        place: ownGameCopies.place,
        state: ownGameCopies.state,
        error: ownGameCopies.error,
      })
      .from(ownGameCopies)
      .innerJoin(
        ownGameVersions,
        eq(ownGameVersions.id, ownGameCopies.versionId),
      )
      .where(eq(ownGameVersions.appId, appId))
      .orderBy(asc(ownGameVersions.seq), asc(ownGameCopies.place));
    return rows.map((row) => ({ ...row, placeName: placeName(row.place) }));
  }).pipe(Effect.orDie);

/** Удаляемой игры для админки уже нет: её убирает оркестратор. */
export const getOwnGame = (
  appId: number,
): Effect.Effect<AdminOwnGameDetail | "notFound", never, Db | PackageStore> =>
  Effect.gen(function* () {
    const card = yield* ownGameCard(appId, { includeHidden: true });
    if (card === undefined || card.deletingAt !== null)
      return "notFound" as const;
    const db = yield* Db;
    const [requirements] = yield* db
      .select({
        minVramBytes: gameRequirements.minVramBytes,
        minRamBytes: gameRequirements.minRamBytes,
        minCpuThreads: gameRequirements.minCpuThreads,
      })
      .from(gameRequirements)
      .where(eq(gameRequirements.appId, appId))
      .pipe(Effect.orDie);
    return {
      appId: card.appId,
      slug: card.slug,
      name: card.name,
      version: card.version,
      published: card.published,
      description: card.description,
      controls: card.controls,
      source: card.source,
      images: {
        cover: card.cover,
        header: card.header,
        hero: card.hero,
        screenshots: card.screenshots,
      },
      requirements: requirements ?? null,
      versions: yield* versionsOf(appId),
      copies: yield* copiesOf(appId),
    };
  });

export const saveOwnGameCard = (input: {
  readonly appId: number;
  readonly name: string;
  readonly description: string;
  readonly controls: ReadonlyArray<OwnGameControl>;
  readonly source: OwnGameSource | null;
  readonly images: OwnGameImages;
}): Effect.Effect<"ok" | "notFound", never, Db | PackageStore> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const store = yield* PackageStore;
    const dropped = yield* db
      .transaction(() =>
        Effect.gen(function* () {
          const [current] = yield* db
            .select({
              cover: ownGames.cover,
              header: ownGames.header,
              hero: ownGames.hero,
              screenshots: ownGames.screenshots,
            })
            .from(ownGames)
            .where(
              and(eq(ownGames.appId, input.appId), isNull(ownGames.deletingAt)),
            )
            .for("update");
          if (current === undefined) return undefined;
          yield* db
            .update(games)
            .set({ name: input.name })
            .where(eq(games.appId, input.appId));
          yield* db
            .update(ownGames)
            .set({
              description: input.description,
              controls: [...input.controls],
              source: input.source,
              cover: input.images.cover,
              header: input.images.header,
              hero: input.images.hero,
              screenshots: [...input.images.screenshots],
            })
            .where(eq(ownGames.appId, input.appId));
          const kept = new Set(imagesOf(input.images));
          return [...new Set(imagesOf(current))].filter(
            (file) => !kept.has(file),
          );
        }),
      )
      .pipe(Effect.orDie);
    if (dropped === undefined) return "notFound" as const;
    // Только то, на что карточка ссылалась: свежая, ещё не сохранённая картинка из
    // открытой формы тоже лежит под этим префиксом.
    yield* Effect.forEach(
      dropped,
      (file) => store.deleteObject(imageFileKey(input.appId, file)),
      { discard: true },
    );
    return "ok" as const;
  });

/** Только пометка: новую попытку раскладки начинает оркестратор. */
export const retryOwnGameCopy = (
  copyId: string,
): Effect.Effect<"ok" | "notFound", never, Db> =>
  Effect.gen(function* () {
    if (!isUuid(copyId)) return "notFound" as const;
    const db = yield* Db;
    const liveVersions = db
      .select({ id: ownGameVersions.id })
      .from(ownGameVersions)
      .innerJoin(ownGames, eq(ownGames.appId, ownGameVersions.appId))
      .where(isNull(ownGames.deletingAt));
    const copy = and(
      eq(ownGameCopies.id, copyId),
      inArray(ownGameCopies.versionId, liveVersions),
    );
    const retried = yield* db
      .update(ownGameCopies)
      .set({
        state: "placing",
        error: null,
        writerId: null,
        spaceBytes: null,
        spaceRequestedAt: null,
        spaceGrantedAt: null,
      })
      .where(and(copy, eq(ownGameCopies.state, "failed")))
      .returning({ id: ownGameCopies.id });
    if (retried.length > 0) return "ok" as const;
    // Копия не в `failed` (уже раскладывается или готова): повтор нажатия не ошибка.
    const [exists] = yield* db
      .select({ id: ownGameCopies.id })
      .from(ownGameCopies)
      .where(copy);
    return exists === undefined ? ("notFound" as const) : ("ok" as const);
  }).pipe(Effect.orDie);

export const deleteOwnGame = (
  appId: number,
  now: Date,
): Effect.Effect<"ok" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .update(ownGames)
      .set({
        published: false,
        deletingAt: sql`coalesce(${ownGames.deletingAt}, ${now.toISOString()}::timestamptz)`,
      })
      .where(eq(ownGames.appId, appId))
      .returning({ appId: ownGames.appId });
    return rows.length > 0 ? ("ok" as const) : ("notFound" as const);
  }).pipe(Effect.orDie);
