// Вход в Steam по QR на сайте: API заводит попытку, оркестратор проводит QR-вход
// steam-session и привязывает Steam, сайт опрашивает статус. Полученный вход
// вписывается в следующий контейнер пользователя (сессия или установщик).
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";

/**
 * Внутренние `pending` (кода ещё нет) и `cancelled` наружу не отдаются. `scanned` —
 * телефон подтвердил, оркестратор завершает вход.
 */
export const SteamLoginView = Schema.Struct({
  attemptId: Schema.String,
  status: Schema.Literals(["waiting", "scanned", "done", "expired", "failed"]),
  qrUrl: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
});
export type SteamLoginView = typeof SteamLoginView.Type;

/** Попытки с этим `attemptId` нет, или она принадлежит другому пользователю. */
export class SteamLoginNotFound extends Schema.TaggedError<SteamLoginNotFound>()(
  "SteamLoginNotFound",
  {},
) {}

/**
 * `reason` при `status: "failed"`. `interrupted` — переподключение агента. После `Scanned`
 * в той же попытке сбой — `notConfirmed`, а не `steamError` (не принят или неверные ответы).
 */
export const steamLoginReasons = {
  otherSteamLinked: "Сначала отвяжите текущий Steam",
  steamTaken: "Этот Steam уже привязан к другому аккаунту",
  interrupted: "Вход прервался, покажите новый код",
  steamError: "Steam не ответил, попробуйте ещё раз",
  notConfirmed: "Вход не подтверждён в приложении Steam, попробуйте ещё раз",
} as const;

/**
 * - `steamLogin.start` — завести новую попытку входа, возвращает её id
 *   (QR появится, когда оркестратор начнёт QR-вход у Steam).
 * - `steamLogin.status` — текущее состояние попытки для поллинга/подписки
 *   экрана; чужая или отсутствующая — `SteamLoginNotFound`.
 */
export const SteamLoginRpcs = RpcGroup.make(
  Rpc.make("steamLogin.start", {
    success: Schema.Struct({ attemptId: Schema.String }),
  }),
  Rpc.make("steamLogin.status", {
    payload: Schema.Struct({ attemptId: Schema.String }),
    success: SteamLoginView,
    error: SteamLoginNotFound,
  }),
).middleware(AuthMiddleware);
