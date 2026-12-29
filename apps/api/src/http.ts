import { AppRpcs } from "@cg/rpc";
import { Effect, Layer } from "effect";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { AccountRpcHandlers } from "./account/rpc";
import { AchievementsRpcHandlers } from "./achievements/rpc";
import { AdminRpcHandlers } from "./admin/rpc";
import { BetterAuth } from "./auth/auth";
import { RpcMiddlewares } from "./auth/currentUser";
import { AuthRpcHandlers, PublicAuthRpcHandlers } from "./auth/rpc";
import { BodyLimit } from "./bodyLimit";
import { BrandedStaticRoute } from "./brand/route";
import { AppConfig, rpcAllowedOrigins } from "./config";
import { DesktopReleases } from "./download/DesktopReleases";
import { DesktopRoutes, DesktopUpload } from "./download/routes";
import { EpicRpcHandlers } from "./epic/rpc";
import { FeedbackImagesRoute } from "./feedback/imagesRoute";
import { FeedbackRpcHandlers } from "./feedback/rpc";
import { LibraryRpcHandlers } from "./library/rpc";
import { SteamArtRoute } from "./library/steamArtRoute";
import { OwnGameImagesRoute } from "./ownGames/imagesRoute";
import { OwnGameUploadRoute } from "./ownGames/uploadRoute";
import { ProfileRpcHandlers } from "./profile/rpc";
import { SessionEvents } from "./session/SessionEvents";
import { SessionRpcHandlers } from "./session/rpc";
import { SessionWindows } from "./session/SessionWindows";
import { StreamProxyRoute } from "./session/streamProxy";
import { ShareGuestRpcHandlers, ShareRpcHandlers } from "./share/rpc";
import { ShareRoute } from "./share/routes";
import { SteamArt } from "./steam/SteamArt";
import { SteamLoginRpcHandlers } from "./steamLogin/rpc";
import { StreamSettingsRpcHandlers } from "./streamSettings/rpc";
import { TimeRpcHandlers } from "./time/rpc";

const HealthRoute = HttpRouter.add(
  "GET",
  "/healthz",
  HttpServerResponse.text("ok"),
);

const AuthRoute = HttpRouter.use((router) =>
  BetterAuth.use((auth) =>
    router.add("*", "/api/auth/*", (request) =>
      HttpServerRequest.toWeb(request).pipe(
        Effect.flatMap((webRequest) =>
          Effect.promise(() => auth.handler(webRequest)),
        ),
        Effect.map(HttpServerResponse.fromWeb),
        Effect.orDie,
      ),
    ),
  ),
);

/** Новая RPC-группа: добавить её хендлеры сюда. */
export const RpcHandlers = Layer.mergeAll(
  AuthRpcHandlers,
  PublicAuthRpcHandlers,
  AccountRpcHandlers,
  AchievementsRpcHandlers,
  AdminRpcHandlers,
  EpicRpcHandlers,
  FeedbackRpcHandlers,
  LibraryRpcHandlers,
  ProfileRpcHandlers,
  SessionRpcHandlers.pipe(
    Layer.provide(SessionEvents.layer),
    Layer.provide(SessionWindows.layer),
    Layer.provide(FetchHttpClient.layer),
  ),
  ShareRpcHandlers.pipe(Layer.provide(SessionEvents.layer)),
  ShareGuestRpcHandlers.pipe(Layer.provide(SessionEvents.layer)),
  TimeRpcHandlers,
  SteamLoginRpcHandlers,
  StreamSettingsRpcHandlers,
  RpcMiddlewares,
);

export { rpcAllowedOrigins } from "./config";

/**
 * Защита от cross-site WebSocket hijacking: cookie сессии SameSite=Lax уходит и с
 * соседних поддоменов (*.brofrong.ru — тот же site), поэтому чужой Origin (или его
 * отсутствие) → 403 до апгрейда. Только здесь: RpcServer склеивает
 * `upgradeHeaders.concat(message.headers)`, и клиент может подменить любой заголовок
 * в сообщении, так что AuthMiddleware Origin доверять не может.
 */
const RpcWebsocketProtocol = Layer.effect(
  RpcServer.Protocol,
  Effect.gen(function* () {
    const { protocol, httpEffect } =
      yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
    const router = yield* HttpRouter.HttpRouter;
    const allowedOrigins = rpcAllowedOrigins(yield* AppConfig);

    yield* router.add(
      "GET",
      "/rpc",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const origin = request.headers.origin;
        if (origin === undefined || !allowedOrigins.has(origin))
          return HttpServerResponse.text("Forbidden origin", { status: 403 });
        return yield* httpEffect;
      }),
    );
    return protocol;
  }),
);

const RpcRoute = RpcServer.layer(AppRpcs).pipe(
  Layer.provide(RpcWebsocketProtocol),
  Layer.provide(RpcHandlers),
  Layer.provide(RpcSerialization.layerNdjson),
);

/**
 * Хранилище и токен выкладки маршрут берёт из окружения сам (`DESKTOP_S3_*`, без ключей — 404),
 * поэтому в `HttpApp` они не входят зависимостью и тестам/деплоям ничего нового не нужно.
 */
const DesktopDownloadRoute = DesktopRoutes.pipe(
  Layer.provide(DesktopReleases.layer),
  Layer.provide(DesktopUpload.layer),
);

const SteamArtRedirect = SteamArtRoute.pipe(
  Layer.provide(SteamArt.layer),
  Layer.provide(FetchHttpClient.layer),
);

/** Всё приложение; запускается через `HttpRouter.serve` (main.ts) или `toWebHandler` (тесты). */
export const HttpApp = Layer.mergeAll(
  BodyLimit,
  HealthRoute,
  AuthRoute,
  RpcRoute,
  StreamProxyRoute,
  DesktopDownloadRoute,
  ShareRoute,
  OwnGameImagesRoute,
  OwnGameUploadRoute,
  FeedbackImagesRoute,
  SteamArtRedirect,
  BrandedStaticRoute,
);
