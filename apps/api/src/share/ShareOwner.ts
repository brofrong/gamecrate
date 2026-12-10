// «Ссылка на сессию» со стороны владельца. Каждая правка доступа — одна транзакция с
// `select ... for update` строки сессии и `access_version + 1`: это единственная точка
// синхронизации конкурентных вызовов на одной сессии.
import { Db, sessionGuests, sessions } from "@cg/db";
import {
  GUEST_ONLINE_MS,
  isShareCode,
  type ShareGuestRow,
  type ShareOwnerView,
} from "@cg/rpc";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { violatedConstraint } from "../dbErrors";
import { isActive } from "../session/SessionRepo";
import { bumpAccessVersion } from "./accessVersion";
import { newShareCode } from "./tokens";

const SLOT_UNIQUE_INDEX = "session_guests_slot_idx";

const SHARE_CODE_UNIQUE_CONSTRAINT = "sessions_share_code_key";

/** Владелец держит место 1. */
const GAMEPAD_SLOTS = [2, 3, 4] as const;

const ownerSessionCols = {
  streamToken: sessions.streamToken,
  streamUrl: sessions.streamUrl,
  streamProtected: sessions.streamProtected,
  streamSharedKeyboard: sessions.streamSharedKeyboard,
  shareCode: sessions.shareCode,
  accessVersion: sessions.accessVersion,
  accessAppliedVersion: sessions.accessAppliedVersion,
};
type OwnerSessionRow = {
  readonly streamToken: string | null;
  readonly streamUrl: string | null;
  readonly streamProtected: boolean;
  readonly streamSharedKeyboard: boolean;
  readonly shareCode: string | null;
  readonly accessVersion: number;
  readonly accessAppliedVersion: number | null;
};

const notKicked = isNull(sessionGuests.kickedAt);

/**
 * `old_session` — у сессии нет `stream_token` (создана до появления токенов);
 * `old_server` — стрим поднят без защищённого режима Selkies (старый образ воркера).
 */
const unavailableReasonOf = (
  row: OwnerSessionRow,
): "old_session" | "old_server" | null => {
  if (row.streamToken === null) return "old_session";
  if (row.streamUrl !== null && !row.streamProtected) return "old_server";
  return null;
};

/**
 * `stream_shared_keyboard` пишет оркестратор по отчёту агента; без метки — старый образ
 * воркера. Именно это, а не `streamProtected`, решает `KeyboardShareUnavailable`.
 */
const keyboardShareOf = (row: {
  readonly streamUrl: string | null;
  readonly streamSharedKeyboard: boolean;
}): "ok" | "old_server" | "not_ready" => {
  if (row.streamUrl === null) return "not_ready";
  if (row.streamSharedKeyboard) return "ok";
  return "old_server";
};

const guestsOf = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        id: sessionGuests.id,
        name: sessionGuests.name,
        slot: sessionGuests.slot,
        mkControl: sessionGuests.mkControl,
        kbControl: sessionGuests.kbControl,
        lastSeenAt: sessionGuests.lastSeenAt,
      })
      .from(sessionGuests)
      .where(and(eq(sessionGuests.sessionId, sessionId), notKicked))
      .orderBy(asc(sessionGuests.joinedAt));
  });

/** `keyboard`/`mouse` — `kb_control`/`mk_control` как есть, без «ИЛИ» (см. `ShareGuestRow`). */
const toGuestRow = (
  guest: {
    readonly id: string;
    readonly name: string;
    readonly slot: number | null;
    readonly mkControl: boolean;
    readonly kbControl: boolean;
    readonly lastSeenAt: Date | null;
  },
  now: Date,
): ShareGuestRow => ({
  id: guest.id,
  name: guest.name,
  online:
    guest.lastSeenAt !== null &&
    now.getTime() - guest.lastSeenAt.getTime() < GUEST_ONLINE_MS,
  slot: guest.slot,
  keyboard: guest.kbControl,
  mouse: guest.mkControl,
});

const toOwnerView = (
  row: OwnerSessionRow,
  guests: ReadonlyArray<Parameters<typeof toGuestRow>[0]>,
  now: Date,
): ShareOwnerView => {
  const unavailable = unavailableReasonOf(row);
  return {
    canShare: unavailable === null,
    unavailable,
    keyboardShare: keyboardShareOf(row),
    code: row.shareCode,
    guests: guests.map((guest) => toGuestRow(guest, now)),
    pending:
      row.accessAppliedVersion === null ||
      row.accessAppliedVersion < row.accessVersion,
  };
};

/** Чужая, нет или терминальная — `undefined`. */
export const ownerView = (
  ownerId: string,
  sessionId: string,
): Effect.Effect<ShareOwnerView | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select(ownerSessionCols)
      .from(sessions)
      .where(
        and(eq(sessions.id, sessionId), eq(sessions.userId, ownerId), isActive),
      );
    if (row === undefined) return undefined;
    const now = yield* DateTime.nowAsDate;
    const guests = yield* guestsOf(sessionId);
    return toOwnerView(row, guests, now);
  }).pipe(Effect.orDie);

/** Первый шаг каждой правки доступа. Чужая, нет или терминальная — `undefined`. */
const lockOwnedSession = (ownerId: string, sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select(ownerSessionCols)
      .from(sessions)
      .where(
        and(eq(sessions.id, sessionId), eq(sessions.userId, ownerId), isActive),
      )
      .for("update");
    return row;
  });

/**
 * Существующий код отдаётся без новой версии: повторное «Поделиться» — не правка доступа.
 * Код старого формата (12 символов base62) `shareInfo` не примет — его заменяем. Коллизию
 * (31^6 ≈ 887 млн) ловит уникальное ограничение, до 5 попыток.
 */
export const createLink = (
  ownerId: string,
  sessionId: string,
): Effect.Effect<
  | { readonly _tag: "ok"; readonly code: string }
  | { readonly _tag: "SessionNotFound" }
  | {
      readonly _tag: "ShareUnavailable";
      readonly reason: "old_session" | "old_server";
    },
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const row = yield* lockOwnedSession(ownerId, sessionId);
        if (row === undefined) return { _tag: "SessionNotFound" as const };
        const reason = unavailableReasonOf(row);
        if (reason !== null)
          return { _tag: "ShareUnavailable" as const, reason };
        if (row.shareCode !== null && isShareCode(row.shareCode))
          return { _tag: "ok" as const, code: row.shareCode };

        for (let attempt = 0; attempt < 5; attempt++) {
          const code = newShareCode();
          const accepted: string | undefined = yield* db
            .update(sessions)
            .set({
              shareCode: code,
              accessVersion: sql`${sessions.accessVersion} + 1`,
            })
            .where(eq(sessions.id, sessionId))
            .pipe(
              Effect.as(code),
              Effect.catch((error) =>
                violatedConstraint(error) === SHARE_CODE_UNIQUE_CONSTRAINT
                  ? Effect.succeed(undefined)
                  : Effect.die(error),
              ),
            );
          if (accepted !== undefined)
            return { _tag: "ok" as const, code: accepted };
        }
        return yield* Effect.die(
          new Error(`Could not allocate a share code for session ${sessionId}`),
        );
      }),
    );
  }).pipe(Effect.orDie);

/** Одна версия доступа на всю правку, не по гостю. */
export const revoke = (
  ownerId: string,
  sessionId: string,
): Effect.Effect<
  { readonly _tag: "ok" } | { readonly _tag: "SessionNotFound" },
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const row = yield* lockOwnedSession(ownerId, sessionId);
        if (row === undefined) return { _tag: "SessionNotFound" as const };
        const now = yield* DateTime.nowAsDate;
        yield* db
          .update(sessionGuests)
          .set({
            kickedAt: now,
            slot: null,
            mkControl: false,
            kbControl: false,
          })
          .where(and(eq(sessionGuests.sessionId, sessionId), notKicked));
        yield* db
          .update(sessions)
          .set({
            shareCode: null,
            accessVersion: sql`${sessions.accessVersion} + 1`,
          })
          .where(eq(sessions.id, sessionId));
        return { _tag: "ok" as const };
      }),
    );
  }).pipe(Effect.orDie);

/**
 * Вне транзакции, только чтобы узнать, какую сессию лочить: гость перечитывается под
 * локом. Гость чужой сессии — `undefined` (`GuestNotFound`), id чужой сессии не раскрывается.
 */
const sessionOfGuest = (ownerId: string, guestId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ sessionId: sessionGuests.sessionId })
      .from(sessionGuests)
      .innerJoin(sessions, eq(sessions.id, sessionGuests.sessionId))
      .where(
        and(
          eq(sessionGuests.id, guestId),
          notKicked,
          eq(sessions.userId, ownerId),
        ),
      );
    return row?.sessionId;
  });

/**
 * Клавиатуру держат сразу несколько гостей, мышь — один (её выдача снимает мышь у остальных).
 * Новую клавиатуру выдаём только при `keyboardShareOf === "ok"`; гостю, который уже её держит,
 * проверку не делаем — иначе после отката агента на старый образ у него ломалась бы смена
 * мыши и геймпада. `KeyboardShareUnavailable` проверяется под локом сессии, до любой правки
 * строк. Место геймпада — наименьшее свободное из 2–4 (владелец — 1), своё занятое не
 * трогается. Нарушение индекса места — лишь запасной путь: лок сессии исключает гонку.
 *
 * Триггер `session_guests_update_trigger` не следит за `kb_control`: до гостя смена доходит
 * только через `bumpAccessVersion` (его слушает триггер на `sessions`). Без этого вызова
 * триггер придётся научить видеть `kb_control`.
 */
export const setGuest = (
  ownerId: string,
  guestId: string,
  gamepad: boolean,
  keyboard: boolean,
  mouse: boolean,
): Effect.Effect<
  | { readonly _tag: "ok" }
  | { readonly _tag: "GuestNotFound" }
  | { readonly _tag: "NoFreeGamepad" }
  | { readonly _tag: "KeyboardShareUnavailable" }
  | { readonly _tag: "SessionNotFound"; readonly sessionId: string },
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const sessionId = yield* sessionOfGuest(ownerId, guestId);
    if (sessionId === undefined) return { _tag: "GuestNotFound" as const };
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const session = yield* lockOwnedSession(ownerId, sessionId);
        if (session === undefined)
          return { _tag: "SessionNotFound" as const, sessionId };
        const [guest] = yield* db
          .select({
            slot: sessionGuests.slot,
            mkControl: sessionGuests.mkControl,
            kbControl: sessionGuests.kbControl,
          })
          .from(sessionGuests)
          .where(and(eq(sessionGuests.id, guestId), notKicked));
        if (guest === undefined) return { _tag: "GuestNotFound" as const };
        if (keyboard && !guest.kbControl && keyboardShareOf(session) !== "ok")
          return { _tag: "KeyboardShareUnavailable" as const };

        let slot: number | null = guest.slot;
        if (!gamepad) {
          slot = null;
        } else if (slot === null) {
          const existing = yield* db
            .select({ slot: sessionGuests.slot })
            .from(sessionGuests)
            .where(and(eq(sessionGuests.sessionId, sessionId), notKicked));
          const taken = new Set(existing.map((row) => row.slot));
          const free = GAMEPAD_SLOTS.find((candidate) => !taken.has(candidate));
          if (free === undefined) return { _tag: "NoFreeGamepad" as const };
          slot = free;
        }

        if (mouse) {
          yield* db
            .update(sessionGuests)
            .set({ mkControl: false })
            .where(
              and(
                eq(sessionGuests.sessionId, sessionId),
                notKicked,
                ne(sessionGuests.id, guestId),
              ),
            );
        }

        const outcome: "ok" | "NoFreeGamepad" = yield* db
          .update(sessionGuests)
          .set({ slot, kbControl: keyboard, mkControl: mouse })
          .where(eq(sessionGuests.id, guestId))
          .pipe(
            Effect.as("ok" as const),
            Effect.catch((error) =>
              violatedConstraint(error) === SLOT_UNIQUE_INDEX
                ? Effect.succeed("NoFreeGamepad" as const)
                : Effect.die(error),
            ),
          );
        if (outcome === "NoFreeGamepad")
          return { _tag: "NoFreeGamepad" as const };
        yield* bumpAccessVersion(sessionId);
        return { _tag: "ok" as const };
      }),
    );
  }).pipe(Effect.orDie);

/** Частичные уникальные индексы смотрят только на не выгнанных — места освобождаются сразу. */
export const kick = (
  ownerId: string,
  guestId: string,
): Effect.Effect<
  | { readonly _tag: "ok" }
  | { readonly _tag: "GuestNotFound" }
  | { readonly _tag: "SessionNotFound"; readonly sessionId: string },
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const sessionId = yield* sessionOfGuest(ownerId, guestId);
    if (sessionId === undefined) return { _tag: "GuestNotFound" as const };
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const session = yield* lockOwnedSession(ownerId, sessionId);
        if (session === undefined)
          return { _tag: "SessionNotFound" as const, sessionId };
        const now = yield* DateTime.nowAsDate;
        const kicked = yield* db
          .update(sessionGuests)
          .set({
            kickedAt: now,
            slot: null,
            mkControl: false,
            kbControl: false,
          })
          .where(and(eq(sessionGuests.id, guestId), notKicked))
          .returning({ id: sessionGuests.id });
        if (kicked.length === 0) return { _tag: "GuestNotFound" as const };
        yield* bumpAccessVersion(sessionId);
        return { _tag: "ok" as const };
      }),
    );
  }).pipe(Effect.orDie);

/**
 * Клавиатуру гостей не трогает: её держат независимо от мыши. Версия растёт в любом
 * случае — это явный запрос владельца.
 */
export const takeBackInput = (
  ownerId: string,
  sessionId: string,
): Effect.Effect<
  { readonly _tag: "ok" } | { readonly _tag: "SessionNotFound" },
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const session = yield* lockOwnedSession(ownerId, sessionId);
        if (session === undefined) return { _tag: "SessionNotFound" as const };
        yield* db
          .update(sessionGuests)
          .set({ mkControl: false })
          .where(
            and(
              eq(sessionGuests.sessionId, sessionId),
              notKicked,
              eq(sessionGuests.mkControl, true),
            ),
          );
        yield* bumpAccessVersion(sessionId);
        return { _tag: "ok" as const };
      }),
    );
  }).pipe(Effect.orDie);
