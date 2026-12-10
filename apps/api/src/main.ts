import { Db, runMigrations } from "@cg/db";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { BetterAuth } from "./auth/auth";
import { serverMaxRequestBodySize } from "./bodyLimit";
import { AppConfig } from "./config";
import { HttpApp } from "./http";
import { OwnGameCatalog } from "./library/OwnGameCatalog";
import { Mailer } from "./mail/Mailer";
import { ProtonDb } from "./steam/ProtonDb";
import { SteamApi } from "./steam/SteamApi";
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

/** `OwnGameCatalog` при построении пишет в БД — строится в `Layer.launch`, уже после миграций. */
const Services = Layer.mergeAll(
  SteamApi.layer,
  SteamStoreApi.layer,
  ProtonDb.layer,
  Mailer.layer,
  OwnGameCatalog.layer,
).pipe(Layer.provide(FetchHttpClient.layer), Layer.provideMerge(Db.layer));

const Server = HttpRouter.serve(HttpApp).pipe(
  Layer.provide(BetterAuth.layer),
  Layer.provide(Services),
  Layer.provide(BunServer),
  Layer.provide(AppConfig.layer),
);

const main = Effect.gen(function* () {
  yield* runMigrations.pipe(Effect.provide(Db.layer));
  return yield* Layer.launch(Server);
});

BunRuntime.runMain(main);
