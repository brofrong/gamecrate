import type { Db } from "@cg/db";
import {
  isEgsAppId,
  isOwnAppId,
  type MonthAchievements,
  type TimePeriod,
} from "@cg/rpc";
import { Effect } from "effect";
import { achievementSchema } from "../library/AchievementSchema";
import * as GameDetailsRepo from "../library/GameDetailsRepo";
import { SteamApi } from "../steam/SteamApi";
import { monthRange, playedGames } from "./TimeRepo";

/** На каждую игру — свой запрос в Steam: берём самые наигранные. */
const gamesLimit = 15;
const steamConcurrency = 5;

export const monthAchievements = (
  userId: string,
  steamId: string | null,
  period: TimePeriod,
  now: Date,
): Effect.Effect<MonthAchievements, never, Db | SteamApi> =>
  Effect.gen(function* () {
    if (steamId === null) return { _tag: "Unlinked" } as const;
    const steam = yield* SteamApi;
    const { from, to } = monthRange(period);
    const played = (yield* playedGames(userId, period))
      .filter((game) => !isEgsAppId(game.appId) && !isOwnAppId(game.appId))
      .slice(0, gamesLimit);

    const results = yield* Effect.forEach(
      played,
      (game) =>
        Effect.gen(function* () {
          const player = yield* steam.getPlayerAchievements(
            steamId,
            game.appId,
          );
          if (player._tag === "Private") return "Private" as const;
          if (player._tag === "None") return [];
          const fresh = player.unlocked.filter((entry) => {
            const at = new Date(entry.unlockedAt);
            return at >= from && at < to;
          });
          if (fresh.length === 0) return [];
          const cached = yield* GameDetailsRepo.get(game.appId);
          const schema = yield* achievementSchema(
            game.appId,
            cached?.achievementsFetchedAt ?? null,
            now,
          );
          const byApiName = new Map(schema.map((row) => [row.apiName, row]));
          return fresh.flatMap((entry) => {
            const row = byApiName.get(entry.apiName);
            return row === undefined
              ? []
              : [
                  {
                    appId: game.appId,
                    gameName: game.name,
                    apiName: row.apiName,
                    name: row.name,
                    description: row.description,
                    icon: row.icon,
                    unlockedAt: entry.unlockedAt,
                  },
                ];
          });
        }),
      { concurrency: steamConcurrency },
    );

    // Приватность в Steam — на весь профиль, а не на игру.
    if (results.includes("Private")) return { _tag: "Private" } as const;
    return {
      _tag: "Ready",
      unlocked: results
        .flatMap((items) => (items === "Private" ? [] : items))
        .sort((a, b) => b.unlockedAt.localeCompare(a.unlockedAt)),
    } as const;
  });
