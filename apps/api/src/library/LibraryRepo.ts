import { Db, games, user, userGames } from "@cg/db";
import { EGS_APP_ID_MIN } from "@cg/rpc";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { Array as Arr, Effect } from "effect";

export interface OwnedGame {
  readonly appId: number;
  readonly name: string;
  readonly playtimeMinutes: number;
  readonly lastPlayedAt?: Date | undefined;
}

/** Размер пачки upsert: 500 строк × ≤5 параметров — далеко от лимита Postgres (65535). */
const batchSize = 500;

/** Нет такого пользователя — undefined. */
export const libraryState = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        steamId: user.steamId,
        librarySyncedAt: user.librarySyncedAt,
        libraryPrivate: user.libraryPrivate,
      })
      .from(user)
      .where(eq(user.id, userId));
    return row;
  });

/** Профиль Steam скрыт: только флаг, сохранённая библиотека не трогается. */
export const markPrivate = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(user)
      .set({ libraryPrivate: true })
      .where(eq(user.id, userId));
  });

export const replaceLibrary = (
  userId: string,
  owned: ReadonlyArray<OwnedGame>,
  now: Date,
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    // Без дублей (ON CONFLICT не может обновить строку дважды за запрос) и по appId:
    // одинаковый порядок блокировок строк `games` у параллельных синхронизаций.
    const list = [
      ...new Map(owned.map((game) => [game.appId, game])).values(),
    ].toSorted((a, b) => a.appId - b.appId);

    yield* db.transaction((tx) =>
      Effect.gen(function* () {
        for (const batch of Arr.chunksOf(list, batchSize)) {
          yield* tx
            .insert(games)
            .values(batch.map(({ appId, name }) => ({ appId, name })))
            .onConflictDoUpdate({
              target: games.appId,
              set: { name: sql`excluded.name`, updatedAt: now },
              setWhere: sql`${games.name} is distinct from excluded.name`,
            });
          yield* tx
            .insert(userGames)
            .values(
              batch.map(({ appId, playtimeMinutes, lastPlayedAt }) => ({
                userId,
                appId,
                playtimeMinutes,
                steamLastPlayedAt: lastPlayedAt ?? null,
                syncedAt: now,
              })),
            )
            .onConflictDoUpdate({
              target: [userGames.userId, userGames.appId],
              set: {
                playtimeMinutes: sql`excluded.playtime_minutes`,
                steamLastPlayedAt: sql`excluded.steam_last_played_at`,
                syncedAt: now,
              },
            });
        }
        // Все строки этой синхронизации получили syncedAt = now; остальных Steam-игр
        // больше нет. Строки EGS (appId >= EGS_APP_ID_MIN) — отдельная библиотека, не трогаем.
        yield* tx
          .delete(userGames)
          .where(
            and(
              eq(userGames.userId, userId),
              ne(userGames.syncedAt, now),
              lt(userGames.appId, EGS_APP_ID_MIN),
            ),
          );
        yield* tx
          .update(user)
          .set({ librarySyncedAt: now, libraryPrivate: false })
          .where(eq(user.id, userId));
      }),
    );
  });

/** Игры EGS исключены: у них свои строки без тира ProtonDB (`EgsRepo.libraryEntries`). */
export const listEntries = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        appId: games.appId,
        name: games.name,
        playtimeMinutes: userGames.playtimeMinutes,
        steamLastPlayedAt: userGames.steamLastPlayedAt,
        protonTier: games.protonTier,
      })
      .from(userGames)
      .innerJoin(games, eq(userGames.appId, games.appId))
      .where(
        and(eq(userGames.userId, userId), lt(userGames.appId, EGS_APP_ID_MIN)),
      )
      .orderBy(
        desc(userGames.playtimeMinutes),
        asc(games.name),
        asc(games.appId),
      );
  });

export const ownedAppIds = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ appId: userGames.appId })
      .from(userGames)
      .where(eq(userGames.userId, userId));
    return rows.map((row) => row.appId);
  });

/** Игры EGS не проверяются: ProtonDB про них не знает, их тир всегда `"pending"`. */
export const staleTierAppIds = (
  appIds: ReadonlyArray<number>,
  checkedBefore: Date,
) =>
  Effect.gen(function* () {
    if (appIds.length === 0) return [];
    const db = yield* Db;
    const rows = yield* db
      .select({ appId: games.appId })
      .from(games)
      .where(
        and(
          inArray(games.appId, [...appIds]),
          lt(games.appId, EGS_APP_ID_MIN),
          or(
            isNull(games.protonCheckedAt),
            lt(games.protonCheckedAt, checkedBefore),
          ),
        ),
      );
    return rows.map((row) => row.appId);
  });

export const setTier = (appId: number, tier: string, checkedAt: Date) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(games)
      .set({ protonTier: tier, protonCheckedAt: checkedAt })
      .where(eq(games.appId, appId));
  });
