// Коллекции и даты запусков из клиента Steam (`steam_libraries`), приходят с коммитом профиля.
import { Db, steamLibraries, user } from "@cg/db";
import type { SteamLibrary } from "@cg/rpc";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";

/**
 * Берётся только привязанный сейчас аккаунт: в профиле могут остаться следы других. Поле, которого
 * агент не прочитал, сохраняет прежнее значение, если аккаунт тот же. Записано — `true`.
 */
export const saveSteamLibrary = (
  userId: string,
  libraries: ReadonlyArray<SteamLibrary>,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ steamId: user.steamId })
      .from(user)
      .where(eq(user.id, userId));
    const library = libraries.find(({ steamId }) => steamId === row?.steamId);
    if (library === undefined) return false;
    const { steamId, collections, lastPlayed } = library;
    const sameAccount = sql`${steamLibraries.steamId} = excluded.steam_id`;
    yield* db
      .insert(steamLibraries)
      .values({
        userId,
        steamId,
        collections: collections ?? null,
        lastPlayed: lastPlayed ?? {},
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: steamLibraries.userId,
        set: {
          steamId,
          updatedAt: now,
          collections:
            collections ??
            sql`case when ${sameAccount} then ${steamLibraries.collections} end`,
          lastPlayed:
            lastPlayed ??
            sql`case when ${sameAccount} then ${steamLibraries.lastPlayed} else '{}'::jsonb end`,
        },
      });
    return true;
  }).pipe(Effect.orDie);
