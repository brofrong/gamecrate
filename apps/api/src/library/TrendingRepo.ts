// «В тренде»: топ GameCrate из наших сессий и три списка Steam, которые держит `SteamCharts`.
import { Db, games } from "@cg/db";
import {
  isEgsAppId,
  isOwnAppId,
  ProtonTier,
  type TrendingEntry,
  type TrendingView,
} from "@cg/rpc";
import { inArray } from "drizzle-orm";
import { Effect, Schema } from "effect";
import * as AntiCheatRepo from "../antiCheat/AntiCheatRepo";
import * as CloudRepo from "./CloudRepo";
import { crateTop } from "./CrateTop";
import * as EgsRepo from "./EgsRepo";
import { riskOf } from "./launchRisk";
import * as LibraryRepo from "./LibraryRepo";
import { coverUrl } from "./LibraryService";
import * as OwnGamesRepo from "./OwnGamesRepo";
import { SteamCharts } from "./SteamCharts";

const isProtonTier = Schema.is(ProtonTier);

type Ranked = Pick<TrendingEntry, "appId" | "name" | "stat" | "movement">;

const protonTiers = (appIds: ReadonlyArray<number>) =>
  Db.use((db) =>
    db
      .select({ appId: games.appId, tier: games.protonTier })
      .from(games)
      .where(inArray(games.appId, [...appIds])),
  ).pipe(
    Effect.map((rows) => new Map(rows.map((row) => [row.appId, row.tier]))),
  );

export const trending = (
  userId: string,
  now: Date,
): Effect.Effect<TrendingView, never, Db | SteamCharts> =>
  Effect.gen(function* () {
    const { charts, items } = yield* SteamCharts.use((steam) => steam.current);
    const [crate, ownedAppIds, published] = yield* Effect.all([
      crateTop(now),
      LibraryRepo.ownedAppIds(userId),
      OwnGamesRepo.libraryOwnGames({ includeHidden: false }),
    ]);
    // Открытые свои игры — в библиотеке у каждого (как в `libraryView`).
    const owned = new Set([
      ...ownedAppIds,
      ...published.map((game) => game.appId),
    ]);

    const appIds = [
      ...new Set(
        [
          ...crate,
          ...charts.topSellers,
          ...charts.mostPlayed,
          ...charts.newReleases,
        ].map((game) => game.appId),
      ),
    ];
    const [cloudStatuses, egsCovers, antiCheats, tiers] = yield* Effect.all([
      CloudRepo.cloudStatuses(appIds),
      EgsRepo.coversOf(appIds.filter(isEgsAppId)),
      AntiCheatRepo.antiCheatsByStoreId(
        "steam",
        appIds
          .filter((appId) => !isEgsAppId(appId) && !isOwnAppId(appId))
          .map(String),
      ),
      protonTiers(appIds),
    ]);

    const toEntry = (game: Ranked): TrendingEntry => {
      const tier = tiers.get(game.appId);
      const risk = riskOf(
        antiCheats.get(String(game.appId)) ?? [],
        isProtonTier(tier) ? tier : "pending",
      );
      return {
        appId: game.appId,
        name: game.name,
        // `coverUrl` ведёт на Steam CDN — для appId EGS там гарантированный 404.
        coverUrl: isEgsAppId(game.appId)
          ? (egsCovers.get(game.appId) ?? "")
          : coverUrl(game.appId),
        cloud: CloudRepo.cloudStatusOf(cloudStatuses, game.appId),
        inLibrary: owned.has(game.appId),
        store: items.get(game.appId)?.store ?? null,
        stat: game.stat,
        ...(game.movement !== undefined ? { movement: game.movement } : {}),
        ...(risk !== undefined ? { risk } : {}),
      };
    };

    return {
      crate: crate.map(toEntry),
      topSellers: charts.topSellers.map(toEntry),
      mostPlayed: charts.mostPlayed.map(toEntry),
      newReleases: charts.newReleases.map(toEntry),
    };
  }).pipe(Effect.orDie);
