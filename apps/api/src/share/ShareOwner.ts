// «Ссылка на сессию» со стороны владельца: представление (`ownerView`),
// создание/отзыв ссылки, права гостей (геймпад, клавиатура и мышь) и их
// выгон. Каждая правка таблицы доступа — одна транзакция с
// `select ... for update` строки сессии (как `setDefaultTariff`,
// `apps/api/src/admin/tariffs.ts`) и `access_version + 1` — единственная
// точка синхронизации конкурентных вызовов на одной сессии.
import { Db, sessionGuests, sessions } from "@cg/db";
import {
  GUEST_ONLINE_MS,
  isShareCode,
  type ShareGuestRow,
  type ShareOwnerView,
} from "@cg/rpc";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { violatedConstraint } from "../admin/dbErrors";
import { isActive } from "../session/SessionRepo";
import { bumpAccessVersion } from "./accessVersion";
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

/**
 * `ShareOwnerView.keyboardShare` — независимо от `unavailableReasonOf`
 * («Поделиться» вообще может быть недоступна): `not_ready` — стрим ещё не
 * поднят (`stream_url` пуст); `ok` — поднят, и образ сессии несёт метку
 * общей клавиатуры (`stream_shared_keyboard`, пишет оркестратор по отчёту
 * агента); `old_server` — поднят, но без метки (старый образ воркера). Эта
 * проверка, а не `streamProtected`, решает `KeyboardShareUnavailable` в
 * `setGuest`.
 */
const keyboardShareOf = (row: {
  readonly streamUrl: string | null;
  readonly streamSharedKeyboard: boolean;
}): "ok" | "old_server" | "not_ready" => {
  if (row.streamUrl === null) return "not_ready";
  if (row.streamSharedKeyboard) return "ok";
  return "old_server";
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
        kbControl: sessionGuests.kbControl,
        lastSeenAt: sessionGuests.lastSeenAt,
      })
      .from(sessionGuests)
      .where(and(eq(sessionGuests.sessionId, sessionId), notKicked))
      .orderBy(asc(sessionGuests.joinedAt));
  });

/**
 * Строка гостя → `ShareGuestRow`: `online` — на связи младше
 * `GUEST_ONLINE_MS`; `keyboard`/`mouse` — `kb_control`/`mk_control` как есть,
 * без «ИЛИ» (см. докстринг `ShareGuestRow`, `packages/rpc/src/share.ts`).
 */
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
    keyboardShare: keyboardShareOf(row),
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

/**
 * Завести (или вернуть уже заведённый) код ссылки. Недоступно сейчас
 * (`unavailableReasonOf`) — `ShareUnavailable`; уже есть код — отдаём его же,
 * без новой версии (повторное «Поделиться» — не правка доступа). Код старого
 * формата (12 символов base62, до rc.25) `shareInfo` уже не примет — такой
 * заменяем новым, как если бы кода не было. Новый код — {@link newShareCode},
 * коллизия (31^6 ≈ 887 млн — редкая) ловится на самой записи и код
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

/**
 * Отозвать ссылку: код сбрасывается, все не выгнанные гости выгоняются
 * (место, клавиатура и мышь снимаются — частичные уникальные индексы
 * смотрят только на не выгнанных). Одна версия доступа на всю правку, не по
 * гостю.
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
 * Сессия не выгнанного гостя `guestId` из сессий владельца `ownerId` (гость
 * чужой сессии или нет такого — `undefined`, то есть `GuestNotFound`: id
 * чужой сессии не раскрывается), вне транзакции — только чтобы узнать, какую
 * сессию лочить. Сам гость перечитывается заново под локом сессии
 * (`setGuest`/`kick`) — между этим чтением и локом его могли выгнать или
 * перенести права другому; терминальность сессии проверяет лок.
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
 * Назначить/снять геймпад (`gamepad`) и/или клавиатуру (`keyboard`,
 * `kb_control`) и/или мышь (`mouse`, `mk_control`) гостю. Место геймпада —
 * наименьшее свободное из 2–4 (владелец — `slot: 1`), уже занятое своё
 * место не трогается; `gamepad: false` снимает место. `keyboard` пишется
 * как есть — её может держать сразу несколько гостей (задача «общая
 * клавиатура»), поэтому в отличие от мыши других гостей `keyboard` не
 * трогает; `keyboard: true` ВКЛЮЧАЕТ клавиатуру гостю, у которого её сейчас
 * нет (`!guest.kbControl`), только если на сессии есть признак общей
 * клавиатуры (`keyboardShareOf(session) === "ok"`) — иначе
 * `KeyboardShareUnavailable`, проверяется под локом сессии, до любой правки
 * строк. У гостя, который уже держит клавиатуру (`guest.kbControl === true`,
 * например её не отобрали при откате образа агента на старый, без общей
 * клавиатуры), `keyboard: true` не проверяет `keyboardShareOf` — так можно
 * менять его мышь/геймпад, не трогая уже выданную клавиатуру (находка F2:
 * иначе старый агент пишет `stream_shared_keyboard: false`, и у гостя с живой
 * клавиатурой переставала работать смена мыши/геймпада). `mouse: true`
 * сначала снимает мышь у всех остальных не выгнанных гостей сессии (перенос,
 * не больше одного сразу — частичный уникальный индекс), их `keyboard` не
 * трогает; `mouse: false` снимает мышь только у самого гостя. Лок строки
 * сессии (`lockOwnedSession`) сериализует конкурентные вызовы на одной
 * сессии, так что свободные места читаются без гонки; нарушение уникального
 * индекса места — запасной путь на тот же случай (`23505` → `NoFreeGamepad`),
 * а не ожидаемый при этом локе исход.
 *
 * Уведомление гостю о смене прав (`session_guests_update_trigger`,
 * `20261208182601_session_share_notify`) следит за `name`, `slot`,
 * `mk_control`, `kicked_at` — НЕ за `kb_control` (находка F3). Сам по себе
 * `kb_control` молча не долетел бы до гостя; это работает только потому, что
 * ниже всегда вызывается `bumpAccessVersion`, которая бьёт `access_version`
 * сессии — а его смену отдельно слушает `session_changed_update_trigger` на
 * таблице `sessions`. Если когда-нибудь `bumpAccessVersion` уберут из этой
 * функции (например, решив, что для чистого изменения клавиатуры он не
 * нужен), триггер на `session_guests` нужно будет научить видеть и
 * `kb_control`, иначе гость перестанет узнавать о выданной клавиатуре.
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

/**
 * Выгнать гостя: `kicked_at`, место, клавиатура и мышь снимаются (частичные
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
 * Забрать мышь у всех гостей сессии себе (владельцу); клавиатуру
 * (`kb_control`) гостей не трогает — спека «Общая клавиатура» §5 (её можно
 * держать независимо от мыши). Версия доступа растёт в любом случае —
 * явный запрос владельца, а не следствие чьего-то выхода.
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
