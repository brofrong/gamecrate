// Ссылка на сессию (спека «Ссылка на сессию»): сторона владельца — RPC-группа
// `share.*`, представление владельца (`ShareOwnerView`) и общие константы/
// ошибки, которыми пользуются и гостевые эндпоинты (задача 8), и сайт.
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";
import { SessionNotFound } from "./session";

/** Максимум одновременно подключённых (online) гостей одной сессии. */
export const MAX_GUESTS_ONLINE = 8;

/** Максимум различных гостей, зашедших по ссылке за всю сессию (анти-спам). */
export const MAX_GUEST_JOINS = 50;

/** «Онлайн» — `last_seen_at` моложе этого (мс). */
export const GUEST_ONLINE_MS = 15_000;

/** Имя cookie гостя (его секрет, задача 8) в браузере гостя. */
export const GUEST_COOKIE = "cg_guest";

/** Максимум символов имени гостя после обрезки пробелов. */
export const GUEST_NAME_MAX = 24;

/** Длина кода ссылки (`share_code`): 12 символов base62. */
export const SHARE_CODE_LENGTH = 12;

const shareCodePattern = /^[0-9A-Za-z]{12}$/;

/** Формат кода ссылки — 12 символов base62, как заводит `newShareCode()`. */
export const isShareCode = (s: string): boolean => shareCodePattern.test(s);

/**
 * Гость в представлении владельца: `slot` — место управления (2–4) или
 * `null` без геймпада; `mkControl` — у этого гостя клавиатура/мышь (на
 * сессию — максимум один); `online` — был на связи младше
 * {@link GUEST_ONLINE_MS}.
 */
export const ShareGuestRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  online: Schema.Boolean,
  slot: Schema.NullOr(Schema.Int),
  mkControl: Schema.Boolean,
});
export type ShareGuestRow = typeof ShareGuestRow.Type;

/**
 * Представление владельца сессии («Поделиться»):
 * - `canShare` — ссылку можно создать/показать (сессия активна, у неё есть
 *   `stream_token`, и либо стрим ещё не поднят, либо он защищён).
 * - `unavailable` — почему нельзя, когда `canShare` ложно: `old_session` —
 *   сессия без `stream_token` (старая, до этой задачи); `old_server` —
 *   стрим уже поднят без защищённого режима (старый образ воркера).
 * - `code` — текущий код ссылки (`sessions.share_code`) или `null`, если
 *   «Поделиться» ещё не нажимали (или её отозвали).
 * - `guests` — гости, которые когда-либо заходили и не выгнаны.
 * - `pending` — правка доступа ещё не применена оркестратором (сравнение
 *   `access_applied_version`/`access_version`) — сайт может показать спиннер.
 */
export const ShareOwnerView = Schema.Struct({
  canShare: Schema.Boolean,
  unavailable: Schema.NullOr(Schema.Literals(["old_session", "old_server"])),
  code: Schema.NullOr(Schema.String),
  guests: Schema.Array(ShareGuestRow),
  pending: Schema.Boolean,
});
export type ShareOwnerView = typeof ShareOwnerView.Type;

/** «Поделиться» недоступна этой сессии — причина в `unavailable` ShareOwnerView. */
export class ShareUnavailable extends Schema.TaggedError<ShareUnavailable>()(
  "ShareUnavailable",
  { reason: Schema.Literals(["old_session", "old_server"]) },
) {}

/** Свободных мест управления (2–4) не осталось. */
export class NoFreeGamepad extends Schema.TaggedError<NoFreeGamepad>()(
  "NoFreeGamepad",
  {},
) {}

/** Гостя с таким id нет (у этого владельца) — не заходил или уже выгнан. */
export class GuestNotFound extends Schema.TaggedError<GuestNotFound>()(
  "GuestNotFound",
  {},
) {}

const SessionId = Schema.Struct({ sessionId: Schema.String });

/**
 * RPC-группа `share.*` (сторона владельца сессии, спека «Ссылка на сессию»):
 * - `share.watch` — поток представления владельца; сразу текущее, затем при
 *   каждом изменении (и не реже чем раз в 5 с, как `session.watchActive`).
 *   Чужая/несуществующая/завершённая сессия — `SessionNotFound`.
 * - `share.create` — завести (или вернуть уже заведённый) код ссылки;
 *   недоступно — `ShareUnavailable`.
 * - `share.revoke` — отозвать ссылку: код сбрасывается, все гости выгнаны.
 * - `share.setGuest` — назначить/снять геймпад (`gamepad`) и/или передать
 *   клавиатуру/мышь (`mkControl`) гостю. Нет мест — `NoFreeGamepad`.
 * - `share.kick` — выгнать гостя.
 * - `share.takeBackInput` — забрать клавиатуру/мышь у всех гостей себе.
 */
export const ShareRpcs = RpcGroup.make(
  Rpc.make("share.watch", {
    payload: SessionId,
    success: ShareOwnerView,
    error: SessionNotFound,
    stream: true,
  }),
  Rpc.make("share.create", {
    payload: SessionId,
    success: Schema.Struct({ code: Schema.String }),
    error: Schema.Union([SessionNotFound, ShareUnavailable]),
  }),
  Rpc.make("share.revoke", {
    payload: SessionId,
    error: SessionNotFound,
  }),
  Rpc.make("share.setGuest", {
    payload: Schema.Struct({
      guestId: Schema.String,
      gamepad: Schema.Boolean,
      mkControl: Schema.Boolean,
    }),
    error: Schema.Union([SessionNotFound, GuestNotFound, NoFreeGamepad]),
  }),
  Rpc.make("share.kick", {
    payload: Schema.Struct({ guestId: Schema.String }),
    error: Schema.Union([SessionNotFound, GuestNotFound]),
  }),
  Rpc.make("share.takeBackInput", {
    payload: SessionId,
    error: SessionNotFound,
  }),
).middleware(AuthMiddleware);
