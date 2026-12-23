import { Db, runMigrations } from "@cg/db";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { Achievements } from "./achievements/Achievements";
import { AchievementSweep } from "./achievements/AchievementSweep";
import { AntiCheatSync } from "./antiCheat/AntiCheatSync";
import { BetterAuth } from "./auth/auth";
import { serverMaxRequestBodySize } from "./bodyLimit";
import { AppConfig } from "./config";
import { HttpApp } from "./http";
import { SteamCharts } from "./library/SteamCharts";
import { Mailer } from "./mail/Mailer";
import { importLegacyOwnGames } from "./ownGames/legacyImport";
import { PackageStore } from "./ownGames/PackageStore";
import { PackageVerifier } from "./ownGames/PackageVerifier";
import { ProtonDb } from "./steam/ProtonDb";
import { SteamApi } from "./steam/SteamApi";
import { SteamChartsApi } from "./steam/SteamChartsApi";
import { SteamOpenData } from "./steam/SteamOpenData";
import { SteamStoreApi } from "./steam/SteamStoreApi";

/** ≈ 501 МиБ только ради выкладки десктоп-сборок; остальным маршрутам `BodyLimit` оставляет 1 МиБ. */
const BunServer = Layer.unwrap(
  AppConfig.useSync((config) =>
    BunHttpServer.layer({
      port: config.port,
      maxRequestBodySize: serverMaxRequestBodySize,
    }),
  ),
);

const Services = Layer.mergeAll(
  SteamApi.layer,
  SteamStoreApi.layer,
  ProtonDb.layer,
  Mailer.layer,
  PackageStore.layer,
  SteamChartsApi.layer,
  SteamOpenData.layer,
).pipe(Layer.provide(FetchHttpClient.layer), Layer.provideMerge(Db.layer));

const Server = Layer.mergeAll(
  HttpRouter.serve(HttpApp),
  PackageVerifier.layer,
  AchievementSweep.layer,
  AntiCheatSync.layer.pipe(Layer.provide(FetchHttpClient.layer)),
).pipe(
  Layer.provide(BetterAuth.layer),
  // Один на сайт и проход: выданное проходом сразу уходит в открытую вкладку.
  Layer.provide(Achievements.layer),
  Layer.provide(SteamCharts.layer),
  Layer.provide(Services),
  Layer.provide(BunServer),
  Layer.provide(AppConfig.layer),
);

const main = Effect.gen(function* () {
  yield* runMigrations.pipe(Effect.provide(Db.layer));
  // Импорт пишет в новые колонки `own_games`: только после миграций.
  yield* AppConfig.use((config) =>
    importLegacyOwnGames(config.ownGamesDir),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(Db.layer, PackageStore.layer, AppConfig.layer),
    ),
  );
  return yield* Layer.launch(Server);
});

BunRuntime.runMain(main);
