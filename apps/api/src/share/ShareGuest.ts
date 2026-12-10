// «Ссылка на сессию» со стороны гостя: вход по ссылке и его собственное
// состояние.
import { randomUUID, timingSafeEqual } from "node:crypto";
import { Db, games, sessionGuests, sessions } from "@cg/db";
import { GUEST_NAME_MAX, isShareCode, type ShareGuestView } from "@cg/rpc";
import { count, eq, sql } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { coverUrl } from "../library/LibraryService";
import { terminalStates } from "../session/SessionRepo";
import { bumpAccessVersion } from "./accessVersion";
import type { GuestCookie } from "./guestCookie";
import { newGuestSecret, newStreamToken, sha256Hex } from "./tokens";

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
