// Данные «Ссылки на сессию» со стороны владельца: представление
// (`ownerView`), создание/отзыв ссылки, права гостей (геймпад, клавиатура и
// мышь) и их выгон. Каждая правка таблицы доступа — одна транзакция с
// `select ... for update` строки сессии (как `setDefaultTariff`,
// `apps/api/src/admin/tariffs.ts`) и `access_version + 1` — единственная
// точка синхронизации конкурентных вызовов на одной сессии.
import { Db, sessionGuests, sessions } from "@cg/db";
import {
  GUEST_ONLINE_MS,
  type ShareGuestRow,
  type ShareOwnerView,
} from "@cg/rpc";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { violatedConstraint } from "../admin/dbErrors";
import { isActive } from "../session/SessionRepo";
import { newShareCode } from "./tokens";

/** Нарушение частичного уникального индекса места геймпада (`sessions.ts`). */
const SLOT_UNIQUE_INDEX = "session_guests_slot_idx";

/** Нарушение уникального ограничения `sessions.share_code` (миграция Task 2). */
const SHARE_CODE_UNIQUE_CONSTRAINT = "sessions_share_code_key";

/** Места геймпада (2–4, владелец — `slot: 1`, см. схему `sessionGuests`). */
const GAMEPAD_SLOTS = [2, 3, 4] as const;

/** Поля строки сессии, нужные бизнес-правилам «Поделиться». */
const ownerSessionCols = {
  streamToken: sessions.streamToken,
  streamUrl: sessions.streamUrl,
  streamProtected: sessions.streamProtected,
  shareCode: sessions.shareCode,
  accessVersion: sessions.accessVersion,
  accessAppliedVersion: sessions.accessAppliedVersion,
};
type OwnerSessionRow = {
  readonly streamToken: string | null;
  readonly streamUrl: string | null;
  readonly streamProtected: boolean;
  readonly shareCode: string | null;
  readonly accessVersion: number;
  readonly accessAppliedVersion: number | null;
};

/** Не выгнанный гость (`kicked_at is null`) — общее условие всех запросов ниже. */
const notKicked = isNull(sessionGuests.kickedAt);

/**
 * Почему «Поделиться» недоступна (`ShareOwnerView.unavailable`): `old_session`
 * — у сессии ещё нет `stream_token` (создана до этой задачи); `old_server` —
 * стрим уже поднят, но без защищённого режима Selkies (старый образ
 * воркера, `StreamReady.protected` не пришёл). `null` — доступна.
 */
const unavailableReasonOf = (
  row: OwnerSessionRow,
): "old_session" | "old_server" | null => {
  if (row.streamToken === null) return "old_session";
  if (row.streamUrl !== null && !row.streamProtected) return "old_server";
  return null;
};

/** Не выгнанные гости сессии, по времени входа — порядок в `ShareOwnerView.guests`. */
const guestsOf = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        id: sessionGuests.id,
        name: sessionGuests.name,
        slot: sessionGuests.slot,
        mkControl: sessionGuests.mkControl,
        lastSeenAt: sessionGuests.lastSeenAt,
      })
      .from(sessionGuests)
      .where(and(eq(sessionGuests.sessionId, sessionId), notKicked))
      .orderBy(asc(sessionGuests.joinedAt));
  });

/** Строка гостя → `ShareGuestRow`: `online` — на связи младше `GUEST_ONLINE_MS`. */
const toGuestRow = (
  guest: {
    readonly id: string;
    readonly name: string;
    readonly slot: number | null;
    readonly mkControl: boolean;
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
  mkControl: guest.mkControl,
});

/** `ShareOwnerView` строки сессии и её (не выгнанных) гостей. */
const toOwnerView = (
  row: OwnerSessionRow,
  guests: ReadonlyArray<Parameters<typeof toGuestRow>[0]>,
  now: Date,
): ShareOwnerView => {
  const unavailable = unavailableReasonOf(row);
  return {
    canShare: unavailable === null,
    unavailable,
    code: row.shareCode,
    guests: guests.map((guest) => toGuestRow(guest, now)),
    pending:
      row.accessAppliedVersion === null ||
      row.accessAppliedVersion < row.accessVersion,
  };
};

/**
 * Представление владельца своей активной сессии; чужая, нет такой, или уже
 * `ended`/`failed` — `undefined` (хендлер `share.*` сам превращает это в
 * `SessionNotFound`).
 */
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

/**
 * Строка сессии владельца (активной) под `for update` — первый шаг каждой
 * мутации доступа: лок строки сессии синхронизирует конкурентные правки
 * одной сессии (как `setDefaultTariff`, `apps/api/src/admin/tariffs.ts`).
 * Чужая, нет, или терминальная — `undefined`.
 */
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

/** `sessions.access_version = access_version + 1` — общее выражение правок доступа. */
const bumpAccessVersion = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(sessions)
      .set({ accessVersion: sql`${sessions.accessVersion} + 1` })
      .where(eq(sessions.id, sessionId));
  });

/**
 * Завести (или вернуть уже заведённый) код ссылки. Недоступно сейчас
 * (`unavailableReasonOf`) — `ShareUnavailable`; уже есть код — отдаём его же,
 * без новой версии (повторное «Поделиться» — не правка доступа). Новый код —
 * {@link newShareCode}, коллизия (62^12 — исключительно редкая, но код виден
 * в адресе ссылки, а не угадывается) ловится на самой записи и код
 * перегенерируется — до 5 попыток.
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
        if (row.shareCode !== null)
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

/**
 * Отозвать ссылку: код сбрасывается, все не выгнанные гости выгоняются
 * (место и клавиатура/мышь снимаются — частичные уникальные индексы смотрят
 * только на не выгнанных). Одна версия доступа на всю правку, не по гостю.
 */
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
          .set({ kickedAt: now, slot: null, mkControl: false })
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
 * Сессия (чужая/нет/терминальная — `undefined`) не выгнанного гостя
 * `guestId`, вне транзакции — только чтобы узнать, какую сессию лочить.
 * Сам гость перечитывается заново под локом сессии (`setGuest`/`kick`) —
 * между этим чтением и локом его могли выгнать или перенести права другому.
 */
const sessionOfGuest = (guestId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ sessionId: sessionGuests.sessionId })
      .from(sessionGuests)
      .where(and(eq(sessionGuests.id, guestId), notKicked));
    return row?.sessionId;
  });

/**
 * Назначить/снять геймпад (`gamepad`) и/или передать клавиатуру и мышь
 * (`mkControl`) гостю. Место геймпада — наименьшее свободное из 2–4 (владелец
 * — `slot: 1`), уже занятое своё место не трогается; `gamepad: false` снимает
 * место. `mkControl: true` сначала снимает клавиатуру/мышь у всех остальных
 * не выгнанных гостей сессии (перенос, не больше одного сразу — частичный
 * уникальный индекс); `false` снимает только у самого гостя. Лок строки
 * сессии (`lockOwnedSession`) сериализует конкурентные вызовы на одной
 * сессии, так что свободные места читаются без гонки; нарушение уникального
 * индекса места — запасной путь на тот же случай (`23505` → `NoFreeGamepad`),
 * а не ожидаемый при этом локе исход.
 */
export const setGuest = (
  ownerId: string,
  guestId: string,
  gamepad: boolean,
  mkControl: boolean,
): Effect.Effect<
  | { readonly _tag: "ok" }
  | { readonly _tag: "GuestNotFound" }
  | { readonly _tag: "NoFreeGamepad" }
  | { readonly _tag: "SessionNotFound"; readonly sessionId: string },
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const sessionId = yield* sessionOfGuest(guestId);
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
          })
          .from(sessionGuests)
          .where(and(eq(sessionGuests.id, guestId), notKicked));
        if (guest === undefined) return { _tag: "GuestNotFound" as const };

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

        if (mkControl) {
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
          .set({ slot, mkControl })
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

/**
 * Выгнать гостя: `kicked_at`, место и клавиатура/мышь снимаются (частичные
 * уникальные индексы смотрят только на не выгнанных — освобождает их для
 * остальных немедленно). Уже выгнан или нет вовсе — `GuestNotFound`.
 */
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
    const sessionId = yield* sessionOfGuest(guestId);
    if (sessionId === undefined) return { _tag: "GuestNotFound" as const };
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const session = yield* lockOwnedSession(ownerId, sessionId);
        if (session === undefined)
          return { _tag: "SessionNotFound" as const, sessionId };
        const now = yield* DateTime.nowAsDate;
        const kicked = yield* db
          .update(sessionGuests)
          .set({ kickedAt: now, slot: null, mkControl: false })
          .where(and(eq(sessionGuests.id, guestId), notKicked))
          .returning({ id: sessionGuests.id });
        if (kicked.length === 0) return { _tag: "GuestNotFound" as const };
        yield* bumpAccessVersion(sessionId);
        return { _tag: "ok" as const };
      }),
    );
  }).pipe(Effect.orDie);

/**
 * Забрать клавиатуру и мышь у всех гостей сессии себе (владельцу). Версия
 * доступа растёт в любом случае — явный запрос владельца, а не следствие
 * чьего-то выхода.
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
