import { Context, Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";
import { AuthMiddleware, Unauthorized } from "./auth";
import { SessionNotFound, SessionState } from "./session";

/** «Онлайн» — `last_seen_at` моложе этого (мс). */
export const GUEST_ONLINE_MS = 15_000;

/** Cookie с секретом гостя. */
export const GUEST_COOKIE = "cg_guest";

/** Символов имени гостя после обрезки пробелов. */
export const GUEST_NAME_MAX = 24;

/** Без похожих символов (0/o, 1/l/i), чтобы ссылку можно было продиктовать. */
export const SHARE_CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

/** 31⁶ ≈ 887 млн вариантов. */
export const SHARE_CODE_LENGTH = 6;

const shareCodePattern = /^[2-9a-hjkmnp-z]{6}$/;

/** Только нижний регистр: код, набранный руками, сперва через {@link normalizeShareCode}. */
export const isShareCode = (s: string): boolean => shareCodePattern.test(s);

export const normalizeShareCode = (s: string): string => s.trim().toLowerCase();

/**
 * `slot` — место геймпада 2–4. `keyboard`/`mouse` — `kb_control`/`mk_control` как есть
 * (клавиатура у многих, мышь у одного), без «ИЛИ»: что мышь даёт клавиатуру в Selkies,
 * решает оркестратор (`accessTable`), а как показать ⌨️ — сайт.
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
 * - `canShare` — сессия активна, есть `stream_token`, стрим не поднят или защищён.
 * - `unavailable`: `old_session` — нет `stream_token`; `old_server` — стрим поднят без
 *   защищённого режима.
 * - `keyboardShare` (независимо от `unavailable`): `not_ready` — стрим не поднят; `ok` —
 *   у образа метка общей клавиатуры; `old_server` — метки нет.
 * - `code: null` — ссылку не создавали или отозвали; `guests` — заходившие и не выгнанные.
 * - `pending` — `access_applied_version` отстаёт от `access_version`.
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

/** Причина — как `ShareOwnerView.unavailable`. */
export class ShareUnavailable extends Schema.TaggedError<ShareUnavailable>()(
  "ShareUnavailable",
  { reason: Schema.Literals(["old_session", "old_server"]) },
) {}

export class NoFreeGamepad extends Schema.TaggedError<NoFreeGamepad>()(
  "NoFreeGamepad",
  {},
) {}

export class GuestNotFound extends Schema.TaggedError<GuestNotFound>()(
  "GuestNotFound",
  {},
) {}

/** `share.setGuest` с `keyboard: true`, когда `keyboardShare !== "ok"`. */
export class KeyboardShareUnavailable extends Schema.TaggedError<KeyboardShareUnavailable>()(
  "KeyboardShareUnavailable",
  {},
) {}

const SessionId = Schema.Struct({ sessionId: Schema.String });

/**
 * Сторона владельца. `share.watch` — сразу текущее, затем при изменении и не реже раза
 * в 5 с; завершённая сессия — тоже `SessionNotFound`. `share.create` идемпотентен.
 * `share.revoke` сбрасывает код и выгоняет всех.
 * `share.setGuest` с `mouse` забирает мышь у прежнего держателя. `share.takeBackInput`
 * забирает только мышь, клавиатуру гостей не трогает.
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

/** `guestId` — id строки `session_guests`. */
export const CurrentGuestShape = Schema.Struct({
  guestId: Schema.String,
  sessionId: Schema.String,
});
export type CurrentGuestShape = typeof CurrentGuestShape.Type;

export class CurrentGuest extends Context.Service<
  CurrentGuest,
  CurrentGuestShape
>()("@cg/rpc/CurrentGuest") {}

/** Требует cookie `GUEST_COOKIE`. */
export class GuestMiddleware extends RpcMiddleware.Service<
  GuestMiddleware,
  { provides: CurrentGuest }
>()("@cg/rpc/GuestMiddleware", { error: Unauthorized }) {}

/**
 * - `linkActive` — `share_code` не отозван, стрим не поднят или защищён; иначе гостя
 *   отключают.
 * - `slot`/`keyboard`/`mouse` — как в `ShareGuestRow`, без «ИЛИ».
 * - `streamToken` — токен Selkies (роль `viewer`), только при `streamReady &&
 *   stream_protected && linkActive && !kicked`.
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
 * Сторона гостя. `share.watchGuest` — сразу текущее, затем при изменении и не реже раза
 * в 5 с. `inputAgeMs` — мс с последнего ввода, учитывается только у гостя с местом,
 * клавиатурой или мышью.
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
