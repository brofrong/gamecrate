// Время в своих играх Steam не знает — считаем по отрезкам игры наших сессий.
import { Db, games, ownGames, playSegments } from "@cg/db";
import {
  EGS_APP_ID_MAX,
  EGS_APP_ID_MIN,
  type OwnGameControl,
  type OwnGameSource,
} from "@cg/rpc";
import {
  type AnyColumn,
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import { Effect } from "effect";

/** Игру можно запустить: есть готовая версия и её не удаляют. */
const launchableOwnGame = and(
  isNotNull(ownGames.version),
  isNull(ownGames.deletingAt),
);

const shownOwnGame = and(eq(ownGames.published, true), launchableOwnGame);

/**
 * Открытые свои игры с готовой версией есть в библиотеке у каждого пользователя.
 * `includeHidden` (админ) добавляет неопубликованные, но тоже только с версией и не удаляемые.
 */
export const libraryOwnGames = (options: {
  readonly includeHidden: boolean;
}): Effect.Effect<
  ReadonlyArray<{
    readonly appId: number;
    readonly name: string;
    readonly published: boolean;
  }>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        appId: ownGames.appId,
        name: games.name,
        published: ownGames.published,
      })
      .from(ownGames)
      .innerJoin(games, eq(ownGames.appId, games.appId))
      .where(options.includeHidden ? launchableOwnGame : shownOwnGame)
      .orderBy(asc(games.name), asc(ownGames.appId));
  }).pipe(Effect.orDie);

export type OwnGameCard = {
  readonly appId: number;
  readonly slug: string;
  readonly name: string;
  readonly version: string | null;
  readonly published: boolean;
  readonly description: string;
  readonly controls: ReadonlyArray<OwnGameControl>;
  readonly source: OwnGameSource | null;
  readonly cover: string | null;
  readonly header: string | null;
  readonly hero: string | null;
  readonly screenshots: ReadonlyArray<string>;
  readonly deletingAt: Date | null;
};

/** Без `includeHidden` — только то, что видят игроки (`libraryOwnGames`). */
export const ownGameCard = (
  appId: number,
  options: { readonly includeHidden: boolean },
): Effect.Effect<OwnGameCard | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        appId: ownGames.appId,
        slug: ownGames.slug,
        name: games.name,
        version: ownGames.version,
        published: ownGames.published,
        description: ownGames.description,
        controls: ownGames.controls,
        source: ownGames.source,
        cover: ownGames.cover,
        header: ownGames.header,
        hero: ownGames.hero,
        screenshots: ownGames.screenshots,
        deletingAt: ownGames.deletingAt,
      })
      .from(ownGames)
      .innerJoin(games, eq(ownGames.appId, games.appId))
      .where(
        options.includeHidden
          ? eq(ownGames.appId, appId)
          : and(eq(ownGames.appId, appId), shownOwnGame),
      );
    return row;
  }).pipe(Effect.orDie);

/**
 * Выключенный магазин EGS скрывает игры EGS целиком, скрытая своя игра и игра без
 * готовой версии тоже не видны — даже в «Недавних» и «В тренде», если в неё уже играли.
 */
export const shownToPlayers = (appId: AnyColumn, egsEnabled: boolean): SQL => {
  const egsVisible = egsEnabled
    ? sql`(${appId} >= ${EGS_APP_ID_MIN} and ${appId} <= ${EGS_APP_ID_MAX})`
    : sql`false`;
  return sql`(${appId} < ${EGS_APP_ID_MIN} or ${egsVisible} or exists (select 1 from ${ownGames} where ${ownGames.appId} = ${appId} and ${ownGames.published} and ${ownGames.version} is not null and ${ownGames.deletingAt} is null))`;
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
