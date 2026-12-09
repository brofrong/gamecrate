// Ссылка на сессию (спека «Ссылка на сессию»): сторона владельца — RPC-группа
// `share.*`, представление владельца (`ShareOwnerView`) и общие константы/
// ошибки, которыми пользуются и гостевые эндпоинты (задача 8), и сайт.
import { Context, Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";
import { AuthMiddleware, Unauthorized } from "./auth";
import { SessionNotFound, SessionState } from "./session";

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

/**
 * Алфавит кода ссылки: строчные буквы и цифры без похожих (0/o, 1/l/i) —
 * ссылку можно продиктовать. 31 символ.
 */
export const SHARE_CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

/** Длина кода ссылки (`share_code`): 6 символов, 31⁶ ≈ 887 млн вариантов. */
export const SHARE_CODE_LENGTH = 6;

const shareCodePattern = /^[2-9a-hjkmnp-z]{6}$/;

/** Формат кода ссылки — как заводит `newShareCode()`. Регистр не важен: см. {@link normalizeShareCode}. */
export const isShareCode = (s: string): boolean => shareCodePattern.test(s);

/** Код из адреса, набранного руками: без пробелов по краям, в нижнем регистре. */
export const normalizeShareCode = (s: string): string => s.trim().toLowerCase();

/**
 * Гость в представлении владельца: `slot` — место управления (2–4) или
 * `null` без геймпада; `keyboard` — у этого гостя клавиатура (`kb_control`
 * как есть в базе — может быть у нескольких гостей одновременно, задача
 * «общая клавиатура»); `mouse` — у него мышь (`mk_control` как есть — не
 * больше одного гостя на сессию); `online` — был на связи младше
 * {@link GUEST_ONLINE_MS}. Поля не содержат «ИЛИ»: держатель мыши без своего
 * `kb_control` придёт сюда с `mouse: true, keyboard: false` — то, что мышь
 * подразумевает клавиатуру на стороне Selkies, это дело оркестратора
 * (`accessTable`), сайт сам решает, как показать ⌨️ (см. контракт задачи 5).
 */
export const ShareGuestRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  online: Schema.Boolean,
  slot: Schema.NullOr(Schema.Int),
  keyboard: Schema.Boolean,
  mouse: Schema.Boolean,
});
export type ShareGuestRow = typeof ShareGuestRow.Type;

/**
 * Представление владельца сессии («Поделиться»):
 * - `canShare` — ссылку можно создать/показать (сессия активна, у неё есть
 *   `stream_token`, и либо стрим ещё не поднят, либо он защищён).
 * - `unavailable` — почему нельзя, когда `canShare` ложно: `old_session` —
 *   сессия без `stream_token` (старая, до этой задачи); `old_server` —
 *   стрим уже поднят без защищённого режима (старый образ воркера).
 * - `keyboardShare` — доступен ли гостям режим общей клавиатуры (независимо
 *   от `unavailable` — «Поделиться» вообще может быть доступна или нет):
 *   `"not_ready"` — стрим ещё не поднят (`stream_url` пуст); `"ok"` — поднят
 *   и образ сессии несёт метку общей клавиатуры (`stream_shared_keyboard`);
 *   `"old_server"` — поднят, но без метки (старый образ воркера). Решает,
 *   можно ли `share.setGuest` с `keyboard: true` (иначе
 *   `KeyboardShareUnavailable`) и что сайт показывает у ⌨️.
 * - `code` — текущий код ссылки (`sessions.share_code`) или `null`, если
 *   «Поделиться» ещё не нажимали (или её отозвали).
 * - `guests` — гости, которые когда-либо заходили и не выгнаны.
 * - `pending` — правка доступа ещё не применена оркестратором (сравнение
 *   `access_applied_version`/`access_version`) — сайт может показать спиннер.
 */
export const ShareOwnerView = Schema.Struct({
  canShare: Schema.Boolean,
  unavailable: Schema.NullOr(Schema.Literals(["old_session", "old_server"])),
  keyboardShare: Schema.Literals(["ok", "old_server", "not_ready"]),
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

/**
 * `share.setGuest` с `keyboard: true` на сессии, где `keyboardShare !==
 * "ok"` (стрим не поднят или образ сервера без метки общей клавиатуры) —
 * клавиатуру гостю отдать нельзя.
 */
export class KeyboardShareUnavailable extends Schema.TaggedError<KeyboardShareUnavailable>()(
  "KeyboardShareUnavailable",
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
 * - `share.setGuest` — назначить/снять геймпад (`gamepad`) и/или
 *   клавиатуру (`keyboard`, несколько гостей сразу — требует
 *   `keyboardShare === "ok"`, иначе `KeyboardShareUnavailable`) и/или мышь
 *   (`mouse`, не больше одного гостя — заберёт её у прежнего держателя).
 *   Нет мест для геймпада — `NoFreeGamepad`.
 * - `share.kick` — выгнать гостя.
 * - `share.takeBackInput` — забрать мышь у всех гостей себе; клавиатуру
 *   (`keyboard`) гостей не трогает.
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
      keyboard: Schema.Boolean,
      mouse: Schema.Boolean,
    }),
    error: Schema.Union([
      SessionNotFound,
      GuestNotFound,
      NoFreeGamepad,
      KeyboardShareUnavailable,
    ]),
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

/** Гость текущего запроса (его кладёт `GuestMiddleware`): id строки `session_guests` и её сессия. */
export const CurrentGuestShape = Schema.Struct({
  guestId: Schema.String,
  sessionId: Schema.String,
});
export type CurrentGuestShape = typeof CurrentGuestShape.Type;

/** Гость текущего запроса в хендлерах RPC (его кладёт `GuestMiddleware`). */
export class CurrentGuest extends Context.Service<
  CurrentGuest,
  CurrentGuestShape
>()("@cg/rpc/CurrentGuest") {}

/** Требует cookie гостя (`cg_guest`, задача 8), даёт `CurrentGuest`. */
export class GuestMiddleware extends RpcMiddleware.Service<
  GuestMiddleware,
  { provides: CurrentGuest }
>()("@cg/rpc/GuestMiddleware", { error: Unauthorized }) {}

/**
 * Представление гостя своей сессии (спека «Ссылка на сессию» §4):
 * - `sessionState`/`streamReady` — состояние сессии и поднят ли стрим.
 * - `linkActive` — ссылка ещё действует (`share_code` не отозван, и либо
 *   стрим ещё не поднят, либо он в защищённом режиме) — иначе гостя можно
 *   отключать (ссылку отозвали на лету).
 * - `name`/`slot`/`keyboard`/`mouse` — его собственные данные (как в
 *   `ShareGuestRow` у владельца — те же «как есть», без «ИЛИ»).
 * - `kicked` — его выгнали; `streamToken` — его токен Selkies (роль
 *   `viewer`), только пока `streamReady && stream_protected && linkActive &&
 *   !kicked` — иначе стрим не открыть или уже нечего.
 */
export const ShareGuestView = Schema.Struct({
  sessionId: Schema.String,
  sessionState: SessionState,
  streamReady: Schema.Boolean,
  linkActive: Schema.Boolean,
  name: Schema.String,
  slot: Schema.NullOr(Schema.Int),
  keyboard: Schema.Boolean,
  mouse: Schema.Boolean,
  kicked: Schema.Boolean,
  streamToken: Schema.NullOr(Schema.String),
});
export type ShareGuestView = typeof ShareGuestView.Type;

const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * RPC-группа `share.*` (сторона гостя, вошедшего по ссылке, задача 8):
 * - `share.watchGuest` — поток его представления; сразу текущее, затем при
 *   каждом изменении (и не реже чем раз в 5 с).
 * - `share.guestHeartbeat` — на связи; `inputAgeMs` — мс с последнего ввода
 *   (учитывается только у гостя с местом, клавиатурой или мышью —
 *   `slot`/`keyboard`/`mouse`).
 */
export const ShareGuestRpcs = RpcGroup.make(
  Rpc.make("share.watchGuest", {
    success: ShareGuestView,
    stream: true,
  }),
  Rpc.make("share.guestHeartbeat", {
    payload: Schema.Struct({ inputAgeMs: NonNegativeInt }),
  }),
).middleware(GuestMiddleware);
