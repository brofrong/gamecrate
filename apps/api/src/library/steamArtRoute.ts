// `GET /steam-art/<appId>/<вид>.jpg` — перенаправление на картинку Steam. Сайт идёт сюда, когда
// адрес, собранный по appId, не нашёлся (`apps/web/src/shared/lib/gameHero.ts`).
import { Db, games } from "@cg/db";
import type { SteamArtKind } from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { SteamArt } from "../steam/SteamArt";

const artPath = /^\/steam-art\/(\d{1,10})\/(header|hero|cover)\.jpg(?:\?.*)?$/;

const maxAppId = 2 ** 31 - 1;

const empty = (status: number, cacheControl: string) =>
  HttpServerResponse.empty({
    status,
    headers: { "cache-control": cacheControl },
  });

const notFound = empty(404, "public, max-age=3600");

/** Только игры каталога: маршрут открыт всем, и перебор appId не должен уходить в Steam. */
const isKnown = (appId: number) =>
  Db.use((db) =>
    db.select({ appId: games.appId }).from(games).where(eq(games.appId, appId)),
  ).pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orDie,
  );

const serve = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const match = artPath.exec(request.url);
    const appId = Number(match?.[1]);
    if (match === null || appId > maxAppId || !(yield* isKnown(appId)))
      return notFound;
    const art = yield* SteamArt;
    const urls = yield* art.urls(appId);
    const url = urls[match[2] as SteamArtKind];
    return url === null
      ? notFound
      : HttpServerResponse.redirect(url, {
          status: 302,
          headers: { "cache-control": "public, max-age=86400" },
        });
  }).pipe(
    Effect.catchTag("SteamArtUnavailable", () =>
      Effect.succeed(empty(503, "no-store")),
    ),
  );

export const SteamArtRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const art = yield* SteamArt;
    yield* router.add("GET", "/steam-art/:appId/:file", (request) =>
      serve(request).pipe(
        Effect.provideService(Db, db),
        Effect.provideService(SteamArt, art),
      ),
    );
  }),
);
