import type { Db } from "@cg/db";
import { Effect } from "effect";
import { type AchievementSchemaEntry, SteamApi } from "../steam/SteamApi";
import * as GameDetailsRepo from "./GameDetailsRepo";

/** Названия и иконки достижений: из кэша, устаревший кэш — из Steam. Пусто — Steam не ответил. */
export const achievementSchema = (
  appId: number,
  fetchedAt: Date | null,
  now: Date,
): Effect.Effect<ReadonlyArray<AchievementSchemaEntry>, never, Db | SteamApi> =>
  Effect.gen(function* () {
    if (
      fetchedAt !== null &&
      now.getTime() - fetchedAt.getTime() < GameDetailsRepo.DETAILS_TTL_MS
    )
      return yield* GameDetailsRepo.listAchievements(appId);
    const steam = yield* SteamApi;
    const rows = yield* steam.getAchievementSchema(appId);
    if (rows === null) return [];
    yield* GameDetailsRepo.replaceAchievements(appId, rows, now);
    return rows;
  });
