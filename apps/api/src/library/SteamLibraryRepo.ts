// Коллекции и даты запусков из клиента Steam (`steam_libraries`, пишет оркестратор).
import { Db, steamLibraries, user } from "@cg/db";
import type { SteamCollection } from "@cg/rpc";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";

/** `undefined` — данных нет или они от прежнего аккаунта Steam. */
export const steamLibrary = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        collections: steamLibraries.collections,
        lastPlayed: steamLibraries.lastPlayed,
      })
      .from(steamLibraries)
      .innerJoin(
        user,
        and(
          eq(user.id, steamLibraries.userId),
          eq(user.steamId, steamLibraries.steamId),
        ),
      )
      .where(eq(steamLibraries.userId, userId));
    return row;
  });

const FAVORITE_ID = "favorite";

/**
 * Только игры библиотеки, без пустых коллекций. «Избранное» — первым и под своим именем: Steam
 * хранит его название на языке, с которым клиент запустили впервые.
 */
export const collectionsView = (
  collections: ReadonlyArray<SteamCollection>,
  appIds: ReadonlySet<number>,
): ReadonlyArray<SteamCollection> =>
  collections
    .map((collection) => ({
      id: collection.id,
      name: collection.id === FAVORITE_ID ? "Избранное" : collection.name,
      appIds: collection.appIds.filter((appId) => appIds.has(appId)),
    }))
    .filter((collection) => collection.appIds.length > 0)
    .toSorted(
      (a, b) =>
        Number(b.id === FAVORITE_ID) - Number(a.id === FAVORITE_ID) ||
        a.name.localeCompare(b.name, "ru", { numeric: true }),
    );
