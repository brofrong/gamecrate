// Каталог своих игр (ПК-портов вне Steam): синхронизация из манифестов репозитория.
import type { OwnGameManifest } from "@cg/rpc";
import { and, eq, notInArray } from "drizzle-orm";
import { Effect } from "effect";
import { Db } from "./Db";
import { gameRequirements, games, ownGames } from "./schema";

export type OwnGameRow = {
  readonly appId: number;
  readonly slug: string;
  readonly version: string;
  readonly published: boolean;
};

/**
 * `published` не трогается — его включает админ. `game_requirements` только
 * вставляются, чтобы не затереть правки админа. Игры без манифеста скрываются,
 * а не удаляются: строка нужна истории сессий; пустой список скрывает все.
 */
export const syncOwnGames = (
  manifests: ReadonlyArray<OwnGameManifest>,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.transaction((tx) =>
      Effect.gen(function* () {
        for (const manifest of manifests) {
          yield* tx
            .insert(games)
            .values({ appId: manifest.appId, name: manifest.name })
            .onConflictDoUpdate({
              target: games.appId,
              set: { name: manifest.name },
            });
          yield* tx
            .insert(ownGames)
            .values({
              appId: manifest.appId,
              slug: manifest.slug,
              version: manifest.version,
            })
            .onConflictDoUpdate({
              target: ownGames.appId,
              set: { slug: manifest.slug, version: manifest.version },
            });
          yield* tx
            .insert(gameRequirements)
            .values({
              appId: manifest.appId,
              minVramBytes: manifest.requirements.minVramBytes,
              minRamBytes: manifest.requirements.minRamBytes,
              minCpuThreads: manifest.requirements.minCpuThreads,
            })
            .onConflictDoNothing();
        }
        const appIds = manifests.map((manifest) => manifest.appId);
        yield* tx
          .update(ownGames)
          .set({ published: false })
          .where(
            appIds.length === 0
              ? eq(ownGames.published, true)
              : and(
                  eq(ownGames.published, true),
                  notInArray(ownGames.appId, appIds),
                ),
          );
      }),
    );
  }).pipe(Effect.orDie);

export const ownGameOf = (
  appId: number,
): Effect.Effect<OwnGameRow | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        appId: ownGames.appId,
        slug: ownGames.slug,
        version: ownGames.version,
        published: ownGames.published,
      })
      .from(ownGames)
      .where(eq(ownGames.appId, appId));
    return row;
  }).pipe(Effect.orDie);
