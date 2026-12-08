// Текущий пользователь RPC и реализации мидлваров AuthMiddleware / AdminMiddleware / GuestMiddleware.
import { Db } from "@cg/db";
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
import { parseGuestCookie } from "../share/guestCookie";
import * as ShareRepo from "../share/ShareRepo";
import { BetterAuth } from "./auth";

export { CurrentUser, type CurrentUserShape } from "@cg/rpc";

/**
 * Сессия Better Auth по заголовкам RPC-запроса. По WebSocket это заголовки
 * запроса апгрейда (в т. ч. cookie), их RpcServer добавляет к каждому сообщению.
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

/** Роль не admin → Forbidden. */
export const AdminMiddlewareLive: Layer.Layer<AdminMiddleware> = Layer.succeed(
  AdminMiddleware,
  AdminMiddleware.of((effect) =>
    CurrentUser.use((user) =>
      user.role === "admin" ? effect : Effect.fail(new Forbidden()),
    ),
  ),
);

/**
 * Cookie гостя (`cg_guest`) из заголовков RPC-запроса → `CurrentGuest` (задача
 * 8). `Db` захватывается при построении слоя (а не внутри замыкания
 * запроса): `GuestMiddleware` объявляет только `provides: CurrentGuest`, так
 * что замыкание ничего больше не должно требовать — обращение к
 * `ShareRepo.guestByCookie` внутри него закрывается через
 * `Effect.provideService` с уже захваченным `db`. Нет cookie, кривая, или
 * секрет не совпал ни с одной строкой — `Unauthorized`; выгнанного гостя
 * `guestByCookie` возвращает как обычного — решает об этом сам хендлер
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

/** Все RPC-мидлвары приложения. */
export const RpcMiddlewares: Layer.Layer<
  AuthMiddleware | AdminMiddleware | GuestMiddleware,
  never,
  BetterAuth | Db
> = Layer.mergeAll(
  AuthMiddlewareLive,
  AdminMiddlewareLive,
  GuestMiddlewareLive,
);
