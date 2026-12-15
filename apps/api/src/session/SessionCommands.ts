import {
  Db,
  gameAvailable,
  games,
  isActive,
  loadBalance,
  ownGameOf,
  type Role,
  sessions,
  user,
  userGames,
} from "@cg/db";
import { isEgsAppId, isOwnAppId, isSessionId, type SessionView } from "@cg/rpc";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import * as EgsRepo from "../library/EgsRepo";
import { newStreamToken } from "../share/tokens";
import { activeRow, toView } from "./SessionViews";

const isBlocked = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ blockedAt: user.blockedAt })
      .from(user)
      .where(eq(user.id, userId));
    return row?.blockedAt !== null && row?.blockedAt !== undefined;
  });

/**
 * Своя игра есть в библиотеке у всех, пока `own_games.published`, есть готовая версия и
 * игру не удаляют; неопубликованную запускает админ (роль на момент запуска).
 */
const ownsGame = (userId: string, role: Role, appId: number) =>
  Effect.gen(function* () {
    if (isOwnAppId(appId)) {
      const own = yield* ownGameOf(appId);
      return (
        own !== undefined &&
        own.version !== null &&
        own.deletingAt === null &&
        (own.published || role === "admin")
      );
    }
    const db = yield* Db;
    const [row] = yield* db
      .select({ appId: games.appId })
      .from(userGames)
      .innerJoin(games, eq(userGames.appId, games.appId))
      .where(and(eq(userGames.userId, userId), eq(userGames.appId, appId)));
    return row !== undefined;
  });

/**
 * Игру EGS сейчас не запустить (магазин выключен, аккаунт Epic не привязан или протух,
 * сторонний лаунчер, пометка админа). `reason` — готовый русский текст для экрана запуска.
 */
export interface EpicUnavailableResult {
  readonly _tag: "EpicUnavailable";
  readonly reason: string;
}

export const isEpicUnavailableResult = (
  value: unknown,
): value is EpicUnavailableResult =>
  typeof value === "object" &&
  value !== null &&
  (value as { readonly _tag?: unknown })._tag === "EpicUnavailable";

/**
 * Существующая активная сессия (любой игры) или новая `queued`. Порядок проверок важен:
 * блокировка → идущая сессия как есть (её не прерывают ни EGS, ни минуты, ни доступность;
 * минуты отключит тик оркестратора) → недоступность EGS (важнее владения: та же причина
 * у всех игроков) → владение → минуты → воркер. `queuePriority` фиксируется на момент
 * постановки. Гонку двух вызовов решает частичный уникальный индекс: проигравший читает
 * сессию победителя.
 */
export const startSession = (
  userId: string,
  role: Role,
  appId: number,
): Effect.Effect<
  | SessionView
  | "NotOwned"
  | "Blocked"
  | "NoServer"
  | "NoMinutes"
  | EpicUnavailableResult,
  never,
  Db
> =>
  Effect.gen(function* () {
    if (yield* isBlocked(userId)) return "Blocked" as const;
    const active = yield* activeRow(userId);
    if (active !== undefined) return yield* toView(active);
    if (isEgsAppId(appId)) {
      const reason = yield* EgsRepo.unavailableReason(appId, userId);
      if (reason !== null) return { _tag: "EpicUnavailable", reason } as const;
    }
    if (!(yield* ownsGame(userId, role, appId))) return "NotOwned" as const;
    const db = yield* Db;
    // Активная сессия может закончиться между вставкой и чтением — тогда ещё попытка.
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = yield* activeRow(userId);
      if (existing !== undefined) return yield* toView(existing);
      const now = yield* DateTime.nowAsDate;
      const balance = yield* loadBalance(userId, now);
      if (balance.remainingMs !== null && balance.remainingMs <= 0)
        return "NoMinutes" as const;
      if (!(yield* gameAvailable(userId, appId, now)))
        return "NoServer" as const;
      const inserted = yield* db
        .insert(sessions)
        .values({
          id: crypto.randomUUID(),
          userId,
          appId,
          state: "queued",
          queuePriority: balance.tariff.queuePriority,
          streamToken: newStreamToken(),
        })
        .onConflictDoNothing()
        .returning({ id: sessions.id });
      if (inserted.length > 0) {
        const created = yield* activeRow(userId);
        if (created !== undefined) return yield* toView(created);
      }
    }
    return yield* Effect.die(
      new Error(`Could not start a session for user ${userId}`),
    );
  }).pipe(Effect.orDie);

/** `max` — миллисекунды; у вызывающих это сутки: больше суток считается сутками. */
export const clampInputAge = (inputAgeMs: number, max: number) =>
  Math.min(Math.max(0, Math.floor(inputAgeMs)), max);

/**
 * `greatest` — вторая вкладка без ввода не отодвигает `lastInputAt` назад. `queueOnly`
 * (вкладка ждёт в очереди) трогает только `clientSeenAt` и только в `queued`; если сессия
 * уже ушла дальше — не ошибка. false — нет своей активной сессии.
 */
export const heartbeat = (
  userId: string,
  sessionId: string,
  inputAgeMs: number,
  queueOnly: boolean,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    if (!isSessionId(sessionId)) return false;
    const db = yield* Db;
    const now = yield* DateTime.nowAsDate;
    const own = and(
      eq(sessions.id, sessionId),
      eq(sessions.userId, userId),
      isActive,
    );
    if (queueOnly) {
      yield* db
        .update(sessions)
        .set({ clientSeenAt: now })
        .where(and(own, eq(sessions.state, "queued")));
      const [found] = yield* db
        .select({ id: sessions.id })
        .from(sessions)
        .where(own);
      return found !== undefined;
    }
    const lastInputAt = new Date(now.getTime() - inputAgeMs);
    const updated = yield* db
      .update(sessions)
      .set({
        clientSeenAt: now,
        lastInputAt: sql`greatest(${sessions.lastInputAt}, ${lastInputAt.toISOString()}::timestamptz)`,
      })
      .where(own)
      .returning({ id: sessions.id });
    return updated.length > 0;
  }).pipe(Effect.orDie);

/** Первый запрос остановки не перезаписывается; общее со `setBlocked` в `admin/users.ts`. */
export const requestStopAt = (now: Date): SQL =>
  sql`coalesce(${sessions.stopRequestedAt}, ${now.toISOString()}::timestamptz)`;

/** Завершённую сессию не трогает, но отвечает true; false — сессии нет под `extraCondition`. */
const stopSession = (
  sessionId: string,
  extraCondition: SQL | undefined,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    if (!isSessionId(sessionId)) return false;
    const db = yield* Db;
    const now = yield* DateTime.nowAsDate;
    const idCondition = eq(sessions.id, sessionId);
    const [found] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        extraCondition === undefined
          ? idCondition
          : and(idCondition, extraCondition),
      );
    if (found === undefined) return false;
    yield* db
      .update(sessions)
      .set({ stopRequestedAt: requestStopAt(now) })
      .where(and(idCondition, isActive));
    return true;
  }).pipe(Effect.orDie);

/** Чужая или нет — false. */
export const requestStop = (
  userId: string,
  sessionId: string,
): Effect.Effect<boolean, never, Db> =>
  stopSession(sessionId, eq(sessions.userId, userId));

/** Без проверки владельца. */
export const adminStop = (
  sessionId: string,
): Effect.Effect<boolean, never, Db> => stopSession(sessionId, undefined);

export const streamUrlOf = (
  userId: string,
  sessionId: string,
): Effect.Effect<string | undefined, never, Db> =>
  Effect.gen(function* () {
    if (!isSessionId(sessionId)) return undefined;
    const db = yield* Db;
    const [row] = yield* db
      .select({ streamUrl: sessions.streamUrl })
      .from(sessions)
      .where(
        and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isActive),
      );
    return row?.streamUrl ?? undefined;
  }).pipe(Effect.orDie);
