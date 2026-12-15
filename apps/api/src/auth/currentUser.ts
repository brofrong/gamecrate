import { Db } from "@cg/db";
import type { CurrentUserShape } from "@cg/rpc";
import {
  AdminMiddleware,
  AuthMiddleware,
  CurrentGuest,
  CurrentUser,
  Forbidden,
  GuestMiddleware,
  Unauthorized,
} from "@cg/rpc";
import { Effect, Layer, Option } from "effect";
import type { HttpServerRequest } from "effect/http";
import { parseGuestCookie } from "../share/guestCookie";
import * as ShareRepo from "../share/ShareRepo";
import { BetterAuth } from "./auth";

export { CurrentUser, type CurrentUserShape } from "@cg/rpc";

/** `undefined` — нет сессии или пользователь не админ: маршрут отвечает 403. */
export const requireAdmin = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<CurrentUserShape | undefined, never, BetterAuth> =>
  BetterAuth.use((auth) => auth.currentUser(request.headers)).pipe(
    Effect.map((user) =>
      Option.isSome(user) && user.value.role === "admin"
        ? user.value
        : undefined,
    ),
  );

/**
 * По WebSocket заголовки — это заголовки запроса апгрейда (с cookie), RpcServer
 * добавляет их к каждому сообщению.
 */
export const AuthMiddlewareLive: Layer.Layer<
  AuthMiddleware,
  never,
  BetterAuth
> = Layer.effect(
  AuthMiddleware,
  BetterAuth.useSync((auth) =>
    AuthMiddleware.of((effect, { headers }) =>
      auth.currentUser(headers).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new Unauthorized()),
            onSome: (user) => Effect.provideService(effect, CurrentUser, user),
          }),
        ),
      ),
    ),
  ),
);

export const AdminMiddlewareLive: Layer.Layer<AdminMiddleware> = Layer.succeed(
  AdminMiddleware,
  AdminMiddleware.of((effect) =>
    CurrentUser.use((user) =>
      user.role === "admin" ? effect : Effect.fail(new Forbidden()),
    ),
  ),
);

/**
 * `Db` захватывается при построении слоя: `GuestMiddleware` объявляет только
 * `provides: CurrentGuest`, и замыкание запроса не может требовать ничего ещё.
 * Выгнанного гостя `guestByCookie` возвращает как обычного — решает хендлер
 * (`share.watchGuest`/`share.guestHeartbeat`), не мидлвар.
 */
export const GuestMiddlewareLive: Layer.Layer<GuestMiddleware, never, Db> =
  Layer.effect(
    GuestMiddleware,
    Effect.gen(function* () {
      const db = yield* Db;
      return GuestMiddleware.of((effect, { headers }) => {
        const cookie = parseGuestCookie(headers.cookie ?? null);
        if (cookie === null) return Effect.fail(new Unauthorized());
        return Effect.provideService(
          ShareRepo.guestByCookie(cookie),
          Db,
          db,
        ).pipe(
          Effect.flatMap((guest) =>
            guest === null
              ? Effect.fail(new Unauthorized())
              : Effect.provideService(effect, CurrentGuest, {
                  guestId: guest.id,
                  sessionId: guest.sessionId,
                }),
          ),
        );
      });
    }),
  );

export const RpcMiddlewares: Layer.Layer<
  AuthMiddleware | AdminMiddleware | GuestMiddleware,
  never,
  BetterAuth | Db
> = Layer.mergeAll(
  AuthMiddlewareLive,
  AdminMiddlewareLive,
  GuestMiddlewareLive,
);
