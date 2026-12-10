// Время в своих играх Steam не знает — считаем по отрезкам игры наших сессий.
import { Db, games, ownGames, playSegments } from "@cg/db";
import { EGS_APP_ID_MAX, EGS_APP_ID_MIN } from "@cg/rpc";
import {
  type AnyColumn,
  and,
  asc,
  eq,
  inArray,
  type SQL,
  sql,
} from "drizzle-orm";
import { Effect } from "effect";

/** Открытые свои игры есть в библиотеке у каждого пользователя. */
export const publishedOwnGames = (): Effect.Effect<
  ReadonlyArray<{ readonly appId: number; readonly name: string }>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({ appId: ownGames.appId, name: games.name })
      .from(ownGames)
      .innerJoin(games, eq(ownGames.appId, games.appId))
      .where(eq(ownGames.published, true))
      .orderBy(asc(games.name), asc(ownGames.appId));
  }).pipe(Effect.orDie);

/**
 * Выключенный магазин EGS скрывает игры EGS целиком, скрытая своя игра тоже
 * не видна — даже в «Недавних» и «В тренде», если в неё уже играли.
 */
export const shownToPlayers = (appId: AnyColumn, egsEnabled: boolean): SQL => {
  const egsVisible = egsEnabled
    ? sql`(${appId} >= ${EGS_APP_ID_MIN} and ${appId} <= ${EGS_APP_ID_MAX})`
    : sql`false`;
  return sql`(${appId} < ${EGS_APP_ID_MIN} or ${egsVisible} or exists (select 1 from ${ownGames} where ${ownGames.appId} = ${appId} and ${ownGames.published}))`;
};

/** Вниз округляется общая сумма отрезков; игры без отрезков в карту не попадают. */
export const ownPlaytimeMinutes = (
  userId: string,
  appIds: ReadonlyArray<number>,
): Effect.Effect<ReadonlyMap<number, number>, never, Db> =>
  Effect.gen(function* () {
    if (appIds.length === 0) return new Map();
    const db = yield* Db;
    const rows = yield* db
      .select({
        appId: playSegments.appId,
        millis: sql<number>`sum(extract(epoch from ${playSegments.endedAt} - ${playSegments.startedAt}) * 1000)::float8`,
      })
      .from(playSegments)
      .where(
        and(
          eq(playSegments.userId, userId),
          inArray(playSegments.appId, [...appIds]),
          eq(playSegments.open, false),
        ),
      )
      .groupBy(playSegments.appId);
    return new Map(
      rows.map((row) => [
        row.appId,
        Math.max(0, Math.floor(Number(row.millis) / 60_000)),
      ]),
    );
  }).pipe(Effect.orDie);
