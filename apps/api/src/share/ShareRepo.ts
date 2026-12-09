// Данные «Ссылки на сессию» со стороны владельца: представление
// (`ownerView`), создание/отзыв ссылки, права гостей (геймпад, клавиатура и
// мышь) и их выгон. Каждая правка таблицы доступа — одна транзакция с
// `select ... for update` строки сессии (как `setDefaultTariff`,
// `apps/api/src/admin/tariffs.ts`) и `access_version + 1` — единственная
// точка синхронизации конкурентных вызовов на одной сессии.
import { randomUUID, timingSafeEqual } from "node:crypto";
import { Db, games, sessionGuests, sessions } from "@cg/db";
import {
  GUEST_NAME_MAX,
  GUEST_ONLINE_MS,
  isSessionId,
  isShareCode,
  type ShareGuestRow,
  type ShareGuestView,
  type ShareOwnerView,
} from "@cg/rpc";
import { and, asc, count, eq, isNull, ne, sql } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { violatedConstraint } from "../admin/dbErrors";
import { coverUrl } from "../library/LibraryService";
import { isActive, terminalStates } from "../session/SessionRepo";
import type { GuestCookie } from "./guestCookie";
import {
  newGuestSecret,
  newShareCode,
  newStreamToken,
  sha256Hex,
} from "./tokens";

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

// --- Сторона гостя (задача 8): вход по ссылке, его собственное состояние. ---

/** Поля гостя, нужные для проверки cookie (секрет) и построения `ShareGuestView`. */
const guestSecretCols = {
  id: sessionGuests.id,
  sessionId: sessionGuests.sessionId,
  secretHash: sessionGuests.secretHash,
};

/** Гость, прошедший проверку cookie (её секрет совпал с хэшем в базе). */
export type GuestRow = {
  readonly id: string;
  readonly sessionId: string;
};

/**
 * Гость по cookie (`cg_guest`): секрет из cookie сравнивается с хэшем в базе
 * через `timingSafeEqual` за постоянное время — обе стороны всегда sha256
 * (32 байта), но длины на всякий случай всё равно сверяются сначала: кривая
 * cookie (не hex/не та длина) не должна бросать. Нет такой строки, или секрет
 * не совпал — `null`. Выгнанного гостя (`kicked_at` не null) эта функция
 * тоже возвращает — решать, что с ним делать (403 на `join`, `kicked: true`
 * в `watchGuest`), оставлено хендлерам.
 */
export const guestByCookie = (
  cookie: GuestCookie,
): Effect.Effect<GuestRow | null, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select(guestSecretCols)
      .from(sessionGuests)
      .where(eq(sessionGuests.id, cookie.guestId));
    if (row === undefined) return null;
    const expected = Buffer.from(row.secretHash, "hex");
    const actual = Buffer.from(sha256Hex(cookie.secret), "hex");
    if (expected.length !== actual.length) return null;
    if (!timingSafeEqual(expected, actual)) return null;
    return { id: row.id, sessionId: row.sessionId };
  }).pipe(Effect.orDie);

/** Всего гостей (когда-либо зашедших, включая выгнанных) у сессии — для имени «Гость N». */
const totalGuestsOf = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ n: count() })
      .from(sessionGuests)
      .where(eq(sessionGuests.sessionId, sessionId));
    return row?.n ?? 0;
  });

/** Состояние ссылки и сессии — ответ `GET /api/share/:code` (без данных владельца, кроме его id). */
export type ShareInfo = {
  readonly state: "ok" | "ended" | "revoked" | "kicked";
  readonly game: { readonly title: string; readonly cover: string } | null;
  readonly joined: boolean;
  readonly ownerSessionId: string | null;
};

const revokedInfo: ShareInfo = {
  state: "revoked",
  game: null,
  joined: false,
  ownerSessionId: null,
};

/** Выгнан ли гость (`kicked_at is not null`); нет такого — `false` (не должно происходить тут). */
const isGuestKicked = (guestId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ kickedAt: sessionGuests.kickedAt })
      .from(sessionGuests)
      .where(eq(sessionGuests.id, guestId));
    return row !== undefined && row.kickedAt !== null;
  });

/**
 * Состояние ссылки `code` для запроса (`userId` — Better Auth, если вошёл;
 * `cookie` — его `cg_guest`, если уже заходил по этой или другой ссылке).
 * Код не из 6 символов `SHARE_CODE_ALPHABET`, или такой сессии нет (включая отозванный —
 * `share_code` после отзыва не хранится, см. `revoke`) — `revoked`, `game:
 * null`. Сессия нашлась, но терминальна — `ended`. `ownerSessionId` — только
 * когда `userId` совпал с владельцем сессии (ни email, ни имя владельца
 * никогда не возвращаются). Гость этой сессии по cookie — `joined: true`,
 * `kicked`, если выгнан; иначе (новый гость) — `ok` (число гостей по ссылке
 * не ограничено, 2026-12-09).
 */
export const shareInfo = (
  code: string,
  userId: string | null,
  cookie: GuestCookie | null,
): Effect.Effect<ShareInfo, never, Db> =>
  Effect.gen(function* () {
    if (!isShareCode(code)) return revokedInfo;
    const db = yield* Db;
    const [row] = yield* db
      .select({
        id: sessions.id,
        userId: sessions.userId,
        state: sessions.state,
        appId: sessions.appId,
        gameName: games.name,
      })
      .from(sessions)
      .innerJoin(games, eq(sessions.appId, games.appId))
      .where(eq(sessions.shareCode, code));
    if (row === undefined) return revokedInfo;
    const ownerSessionId = row.userId === userId ? row.id : null;
    const game = { title: row.gameName, cover: coverUrl(row.appId) };
    if (terminalStates.includes(row.state))
      return {
        state: "ended",
        game,
        joined: false,
        ownerSessionId,
      } as ShareInfo;
    const guest = cookie === null ? null : yield* guestByCookie(cookie);
    if (guest !== null && guest.sessionId === row.id) {
      const kicked = yield* isGuestKicked(guest.id);
      return {
        state: kicked ? "kicked" : "ok",
        game,
        joined: true,
        ownerSessionId,
      } as ShareInfo;
    }
    return {
      state: "ok",
      game,
      joined: false,
      ownerSessionId,
    } as ShareInfo;
  }).pipe(Effect.orDie);

/** Имя по умолчанию для n-го зашедшего гостя сессии (считая этого). */
const defaultGuestName = (n: number): string => `Гость ${n}`;

/** Итог `join` — ответ `POST /api/share/:code/join` строит из него хендлер (routes.ts). */
export type JoinResult =
  | {
      readonly _tag: "ok";
      readonly sessionId: string;
      readonly guestId: string;
      readonly secret: string;
      /** Завёлся новый гость (не повторный вход по живой cookie) — роут считает это в join-лимитёре. */
      readonly created: boolean;
    }
  | { readonly _tag: "revoked" }
  | { readonly _tag: "ended" }
  | { readonly _tag: "kicked" }
  /** Новый гость был бы создан, но `allowNewGuest` запрещает (найдёнка F1, лимит адреса). */
  | { readonly _tag: "busy" };

/**
 * Войти по ссылке `code`: одна транзакция с `for update` строки сессии —
 * активна и `share_code = code` (иначе `revoked`/`ended`, как в `shareInfo`),
 * синхронизирует конкурентные входы той же сессии. Живая (не выгнанная)
 * cookie этой же сессии — повторный вход: тот же `sessionId`, новой строки
 * нет, секрет — тот же, что принесла cookie (новый не заводится), `created:
 * false`; это разрешено ВСЕГДА, даже если `allowNewGuest` false — лимит на
 * адрес (F1) бьёт только по новым гостям, не по повторным входам своих же.
 * Выгнанная cookie этой сессии — `kicked`. Иначе — новый гость: если
 * `allowNewGuest` false (адрес исчерпал лимит новых входов за окно, см.
 * `makeShareJoinLimiter` в `missLimiter.ts`) — `busy`, строка не заводится.
 * Иначе заводится (число гостей по ссылке не ограничено, 2026-12-09): имя —
 * обрезка до {@link GUEST_NAME_MAX} или, если пустое, «Гость N» по номеру
 * входа; новый секрет ({@link newGuestSecret}, в базе — только его
 * `sha256Hex`) и собственный токен Selkies ({@link newStreamToken});
 * `access_version +1` (как любая правка состава гостей, см.
 * `bumpAccessVersion`); `created: true`.
 */
export const join = (
  code: string,
  name: string,
  cookie: GuestCookie | null,
  allowNewGuest: boolean,
): Effect.Effect<JoinResult, never, Db> =>
  Effect.gen(function* () {
    if (!isShareCode(code)) return { _tag: "revoked" as const };
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const [session] = yield* db
          .select({ id: sessions.id, state: sessions.state })
          .from(sessions)
          .where(eq(sessions.shareCode, code))
          .for("update");
        if (session === undefined) return { _tag: "revoked" as const };
        if (terminalStates.includes(session.state))
          return { _tag: "ended" as const };

        if (cookie !== null) {
          const existing = yield* guestByCookie(cookie);
          if (existing !== null && existing.sessionId === session.id) {
            if (yield* isGuestKicked(existing.id))
              return { _tag: "kicked" as const };
            return {
              _tag: "ok" as const,
              sessionId: session.id,
              guestId: existing.id,
              secret: cookie.secret,
              created: false,
            };
          }
        }

        if (!allowNewGuest) return { _tag: "busy" as const };

        const joinedSoFar = yield* totalGuestsOf(session.id);
        const trimmed = name.trim();
        const guestName =
          trimmed.length > 0
            ? trimmed.slice(0, GUEST_NAME_MAX)
            : defaultGuestName(joinedSoFar + 1);

        const now = yield* DateTime.nowAsDate;
        const guestId = randomUUID();
        const secret = newGuestSecret();
        yield* db.insert(sessionGuests).values({
          id: guestId,
          sessionId: session.id,
          name: guestName,
          secretHash: sha256Hex(secret),
          streamToken: newStreamToken(),
          lastSeenAt: now,
        });
        yield* bumpAccessVersion(session.id);
        return {
          _tag: "ok" as const,
          sessionId: session.id,
          guestId,
          secret,
          created: true,
        };
      }),
    );
  }).pipe(Effect.orDie);

/**
 * Представление гостя своей сессии (`share.watchGuest`). Строка гостя делась
 * (не бывает — `session_guests` не удаляют отдельно, только каскадом с
 * сессией, под наблюдателя не попадёт) или сама сессия — `undefined`
 * (вызывающий, `rpc.ts`, считает это невозможным путём и роняет эффект).
 * `linkActive`/`streamToken` — по правилам спеки §4 (см. комментарий
 * `ShareGuestView`, `packages/rpc/src/share.ts`).
 */
export const guestView = (
  guestId: string,
  now: Date,
): Effect.Effect<ShareGuestView | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [guest] = yield* db
      .select({
        sessionId: sessionGuests.sessionId,
        name: sessionGuests.name,
        slot: sessionGuests.slot,
        mkControl: sessionGuests.mkControl,
        kbControl: sessionGuests.kbControl,
        kickedAt: sessionGuests.kickedAt,
        streamToken: sessionGuests.streamToken,
      })
      .from(sessionGuests)
      .where(eq(sessionGuests.id, guestId));
    if (guest === undefined) return undefined;
    const [session] = yield* db
      .select({
        state: sessions.state,
        streamUrl: sessions.streamUrl,
        streamProtected: sessions.streamProtected,
        shareCode: sessions.shareCode,
      })
      .from(sessions)
      .where(eq(sessions.id, guest.sessionId));
    if (session === undefined) return undefined;
    const kicked = guest.kickedAt !== null;
    const streamReady = session.streamUrl !== null;
    const linkActive =
      session.shareCode !== null &&
      (session.streamUrl === null || session.streamProtected);
    return {
      sessionId: guest.sessionId,
      sessionState: session.state,
      streamReady,
      linkActive,
      name: guest.name,
      slot: guest.slot,
      keyboard: guest.kbControl,
      mouse: guest.mkControl,
      kicked,
      streamToken:
        streamReady && session.streamProtected && linkActive && !kicked
          ? guest.streamToken
          : null,
    };
  }).pipe(Effect.orDie);

/**
 * На связи: `share.guestHeartbeat`. Выгнанного гостя не трогает вовсе (ни
 * `last_seen_at`, ничего). Иначе всегда обновляет свой `last_seen_at = now`
 * (включая зрителя без места/клавиатуры/мыши) — но `sessions.last_input_at`
 * (общий таймер простоя сессии) правит только у гостя с местом геймпада,
 * `mkControl` или `kbControl` — через `greatest(прежний, now − inputAgeMs)`,
 * как `SessionRepo.heartbeat`; `inputAgeMs` вызывающий (`rpc.ts`) уже
 * прогнал через `SessionRepo.clampInputAge`. `sessions.client_seen_at` эта
 * функция не трогает никогда — это поле только владельца.
 */
export const guestHeartbeat = (
  guestId: string,
  inputAgeMs: number,
  now: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [guest] = yield* db
      .select({
        sessionId: sessionGuests.sessionId,
        slot: sessionGuests.slot,
        mkControl: sessionGuests.mkControl,
        kbControl: sessionGuests.kbControl,
        kickedAt: sessionGuests.kickedAt,
      })
      .from(sessionGuests)
      .where(eq(sessionGuests.id, guestId));
    if (guest === undefined || guest.kickedAt !== null) return;
    yield* db
      .update(sessionGuests)
      .set({ lastSeenAt: now })
      .where(eq(sessionGuests.id, guestId));
    if (guest.slot === null && !guest.mkControl && !guest.kbControl) return;
    const lastInputAt = new Date(now.getTime() - inputAgeMs);
    yield* db
      .update(sessions)
      .set({
        lastInputAt: sql`greatest(${sessions.lastInputAt}, ${lastInputAt.toISOString()}::timestamptz)`,
      })
      .where(eq(sessions.id, guest.sessionId));
  }).pipe(Effect.orDie);

// --- Прокси стрима (задача 9): кто это и с каким токеном идти к Selkies. ---

/** Доступ к стриму сессии: адрес Selkies из БД и токен человека для Selkies. */
export type StreamAccess = {
  readonly streamUrl: string;
  /** `Authorization: Bearer` и `client_token` HELLO; `null` — незащищённая сессия, как раньше. */
  readonly bearer: string | null;
  /**
   * Гость: его место геймпада в базе (`slot`, 2–4 или `null` — без места);
   * прокси пускает в HELLO только это место, иначе `client_slot: -1`.
   * Владелец — `null` (его HELLO не трогается).
   */
  readonly guest: { readonly slot: number | null } | null;
};

/**
 * Кто открывает стрим сессии `sessionId` (спека «Ссылка на сессию» §5).
 * Сначала владелец активной сессии с готовым стримом (`userId` — Better
 * Auth): его `stream_token`, если стрим защищён, иначе `bearer: null` (как
 * до «Поделиться»). Иначе гость этой сессии по cookie `cg_guest` (секрет
 * совпал — `guestByCookie`), не выгнан, ссылка не отозвана (`share_code` не
 * `null`), стрим защищён — его собственный `stream_token`. Вошедший на сайт
 * не владелец с cookie гостя пускается как этот гость. Иначе `null` (403).
 * Ничего не пишет (ни `client_seen_at`, ни `last_seen_at` гостя).
 */
export const streamAccessOf = (
  userId: string | null,
  cookie: GuestCookie | null,
  sessionId: string,
): Effect.Effect<StreamAccess | null, never, Db> =>
  Effect.gen(function* () {
    if (!isSessionId(sessionId)) return null;
    const db = yield* Db;
    const [row] = yield* db
      .select({
        userId: sessions.userId,
        streamUrl: sessions.streamUrl,
        streamToken: sessions.streamToken,
        streamProtected: sessions.streamProtected,
        shareCode: sessions.shareCode,
      })
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), isActive));
    if (row === undefined || row.streamUrl === null) return null;
    if (userId !== null && row.userId === userId)
      return {
        streamUrl: row.streamUrl,
        bearer: row.streamProtected ? row.streamToken : null,
        guest: null,
      };
    if (cookie === null || !row.streamProtected || row.shareCode === null)
      return null;
    const guest = yield* guestByCookie(cookie);
    if (guest === null || guest.sessionId !== sessionId) return null;
    const [guestRow] = yield* db
      .select({
        streamToken: sessionGuests.streamToken,
        kickedAt: sessionGuests.kickedAt,
        slot: sessionGuests.slot,
      })
      .from(sessionGuests)
      .where(eq(sessionGuests.id, guest.id));
    if (guestRow === undefined || guestRow.kickedAt !== null) return null;
    return {
      streamUrl: row.streamUrl,
      bearer: guestRow.streamToken,
      guest: { slot: guestRow.slot },
    };
  }).pipe(Effect.orDie);
