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

const guestSecretCols = {
  id: sessionGuests.id,
  sessionId: sessionGuests.sessionId,
  secretHash: sessionGuests.secretHash,
};

export type GuestRow = {
  readonly id: string;
  readonly sessionId: string;
};

/**
 * Сравнение за постоянное время; длины сверяются заранее, чтобы кривая cookie не бросала
 * из `timingSafeEqual`. Выгнанного гостя тоже возвращает — решают вызывающие.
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

/** Включая выгнанных — для имени «Гость N». */
const totalGuestsOf = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ n: count() })
      .from(sessionGuests)
      .where(eq(sessionGuests.sessionId, sessionId));
    return row?.n ?? 0;
  });

/** Ответ `GET /api/share/:code`: данных владельца не раскрывает. */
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
 * Отозванный код не хранится, поэтому неверный и отозванный неразличимы — `revoked`.
 * `ownerSessionId` — только самому владельцу. Число гостей по ссылке не ограничено.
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

const defaultGuestName = (n: number): string => `Гость ${n}`;

export type JoinResult =
  | {
      readonly _tag: "ok";
      readonly sessionId: string;
      readonly guestId: string;
      readonly secret: string;
      /** Новый гость, а не повторный вход по cookie — считается в лимите входов. */
      readonly created: boolean;
    }
  | { readonly _tag: "revoked" }
  | { readonly _tag: "ended" }
  | { readonly _tag: "kicked" }
  /** Адрес исчерпал лимит новых входов (`allowNewGuest`). */
  | { readonly _tag: "busy" };

/**
 * `for update` строки сессии синхронизирует конкурентные входы. Повторный вход по живой
 * cookie разрешён всегда: лимит адреса бьёт только по новым гостям.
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
 * `undefined` не бывает на деле: строки гостей удаляются только каскадом с сессией.
 * Правила `linkActive`/`streamToken` — в `ShareGuestView`.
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
 * Таймер простоя сессии (`last_input_at`) двигает только гость с геймпадом, клавиатурой
 * или мышью; зритель — лишь свой `last_seen_at`. `client_seen_at` — поле только владельца.
 * `inputAgeMs` уже ограничен вызывающим. Выгнанного гостя не трогает вовсе.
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
