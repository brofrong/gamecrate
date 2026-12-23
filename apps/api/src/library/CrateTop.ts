// Топ GameCrate: разные игроки за 7 суток. Игр меньше десяти — добираем теми, что запускали за
// 30 суток. Движение — разница с местом в предыдущие 7 суток.
import { Db, games, isActive, loadEgsSettings, sessions } from "@cg/db";
import type { TrendingStat } from "@cg/rpc";
import { and, count, countDistinct, eq, gte, ne, sql } from "drizzle-orm";
import { Effect } from "effect";
import * as OwnGamesRepo from "./OwnGamesRepo";

export const TOP_SIZE = 10;

const dayMillis = 24 * 60 * 60 * 1000;

export type CrateGame = {
  readonly appId: number;
  readonly name: string;
  readonly stat: Extract<TrendingStat, { _tag: "Crate" }>;
  readonly movement?: number | null;
};

export const crateTop = (
  now: Date,
): Effect.Effect<ReadonlyArray<CrateGame>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const daysAgo = (days: number) =>
      new Date(now.getTime() - days * dayMillis);
    const weekAgo = daysAgo(7).toISOString();
    const twoWeeksAgo = daysAgo(14).toISOString();
    const shown = OwnGamesRepo.shownToPlayers(
      sessions.appId,
      (yield* loadEgsSettings).enabled,
    );

    const [rows, live] = yield* Effect.all([
      db
        .select({
          appId: games.appId,
          name: games.name,
          week: sql<number>`(count(distinct ${sessions.userId}) filter (where ${sessions.createdAt} >= ${weekAgo}::timestamptz))::int`,
          previous: sql<number>`(count(distinct ${sessions.userId}) filter (where ${sessions.createdAt} >= ${twoWeeksAgo}::timestamptz and ${sessions.createdAt} < ${weekAgo}::timestamptz))::int`,
          month: countDistinct(sessions.userId),
        })
        .from(sessions)
        .innerJoin(games, eq(sessions.appId, games.appId))
        .where(
          and(
            gte(sessions.createdAt, daysAgo(30)),
            ne(sessions.state, "failed"),
            shown,
          ),
        )
        .groupBy(games.appId, games.name),
      db
        .select({ appId: sessions.appId, playing: count(sessions.id) })
        .from(sessions)
        .where(isActive)
        .groupBy(sessions.appId),
    ]);
    const playing = new Map(live.map((row) => [row.appId, row.playing]));

    const previousRank = new Map(
      rows
        .filter((row) => row.previous > 0)
        .toSorted(
          (a, b) => b.previous - a.previous || a.name.localeCompare(b.name),
        )
        .map((row, index) => [row.appId, index + 1]),
    );

    return rows
      .toSorted(
        (a, b) =>
          b.week - a.week ||
          b.month - a.month ||
          a.name.localeCompare(b.name) ||
          a.appId - b.appId,
      )
      .slice(0, TOP_SIZE)
      .map((row, index): CrateGame => {
        const before = previousRank.get(row.appId);
        return {
          appId: row.appId,
          name: row.name,
          stat: {
            _tag: "Crate",
            playing: playing.get(row.appId) ?? 0,
            players: row.week > 0 ? row.week : row.month,
            period: row.week > 0 ? "week" : "month",
          },
          // Пустая прошлая неделя сделала бы новичками весь список.
          ...(row.week > 0 && previousRank.size > 0
            ? { movement: before === undefined ? null : before - (index + 1) }
            : {}),
        };
      });
  }).pipe(Effect.orDie);
