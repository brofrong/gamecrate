// Команды над сессиями пользователя: создание, heartbeat клиента, запрос
// остановки и адрес стрима для прокси.
import {
  Db,
  gameAvailable,
  games,
  isActive,
  loadBalance,
  ownGameOf,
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

/** Пользователь заблокирован администратором (`admin.users.setBlocked`). */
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
 * Игра есть и в каталоге, и в библиотеке пользователя. Своя игра
 * (`isOwnAppId`) — в библиотеке у всех, пока она открыта игрокам
 * (`own_games.published`); Steam не нужен.
 */
const ownsGame = (userId: string, appId: number) =>
  Effect.gen(function* () {
    if (isOwnAppId(appId)) return (yield* ownGameOf(appId))?.published === true;
    const db = yield* Db;
    const [row] = yield* db
      .select({ appId: games.appId })
      .from(userGames)
      .innerJoin(games, eq(userGames.appId, games.appId))
      .where(and(eq(userGames.userId, userId), eq(userGames.appId, appId)));
    return row !== undefined;
  });

/**
 * Результат `startSession` для игры Epic Games Store (план «Epic Games
 * Store»), которую прямо сейчас не запустить: магазин выключен, аккаунт Epic
 * не привязан или протух, либо сама игра не запускается в GameCrate
 * (сторонний лаунчер или пометка админа). `reason` — готовый русский текст
 * (`EgsRepo.unavailableReason`), его и показывает экран запуска.
 */
export interface EpicUnavailableResult {
  readonly _tag: "EpicUnavailable";
  readonly reason: string;
}

/** Различает `EpicUnavailableResult` среди прочих результатов `startSession`. */
export const isEpicUnavailableResult = (
  value: unknown,
): value is EpicUnavailableResult =>
  typeof value === "object" &&
  value !== null &&
  (value as { readonly _tag?: unknown })._tag === "EpicUnavailable";

/**
 * Активная сессия пользователя: существующая (любой игры) или новая `queued`
 * для `appId`. Пользователь заблокирован (`user.blocked_at`) — `"Blocked"`
 * (проверяется до владения игрой — блокировка важнее отсутствия игры). Игра
 * Epic Games Store (план «Epic Games Store», `isEgsAppId`), которую сейчас не
 * запустить (магазин выключен, нужна привязка/повторная привязка аккаунта
 * Epic, игра заблокирована или несовместима) — `EpicUnavailableResult`, тоже
 * до проверки владения: игрок мог никогда не владеть игрой, но причина
 * недоступности самого магазина важнее этого различия (та же игра у другого
 * игрока недоступна по той же причине). Игры нет в библиотеке — `"NotOwned"`.
 * Минут по тарифу не осталось (`loadBalance`, `@cg/db`, спека §3) —
 * `"NoMinutes"` (проверяется только когда активной сессии ещё нет — уже
 * идущую игру нехватка минут не прерывает, это сделает отдельный тик
 * оркестратора). Игра недоступна — нет сейчас ни одного подходящего воркера
 * (`gameAvailable`, спека §3) — `"NoServer"`; уже активная сессия (любой
 * игры) возвращается как есть, раньше всех прочих проверок (минут,
 * доступности, EGS, владения) — магазин EGS могли выключить, аккаунт Epic
 * отвязать, игру заблокировать или сделать недоступной, минуты кончиться —
 * всё уже после запуска, идущую сессию это не прерывает (code review M3 —
 * «Идущие сессии не прерываются»). Новая сессия
 * сохраняет приоритет очереди (`queuePriority`) действующего тарифа на
 * момент постановки — тариф может поменяться позже, сессия приоритет не
 * пересчитывает. Гонка двух вызовов решается частичным уникальным индексом:
 * вставка без конфликта не проходит (`ON CONFLICT DO NOTHING`), и
 * проигравший читает сессию победителя.
 */
export const startSession = (
  userId: string,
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
    // Идущую сессию (любой игры) возвращаем до проверок самого `appId` —
    // переключатель EGS выключили, игру заблокировали или с пользователя
    // сняли привязку Epic уже после запуска, это не должно прерывать то, что
    // уже идёт (code review M3 — «Идущие сессии не прерываются»).
    const active = yield* activeRow(userId);
    if (active !== undefined) return yield* toView(active);
    if (isEgsAppId(appId)) {
      const reason = yield* EgsRepo.unavailableReason(appId, userId);
      if (reason !== null)
        return { _tag: "EpicUnavailable", reason } as const;
    }
    if (!(yield* ownsGame(userId, appId))) return "NotOwned" as const;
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

/** Максимум `inputAgeMs`: больше суток — считается сутками. */
export const clampInputAge = (inputAgeMs: number, max: number) =>
  Math.min(Math.max(0, Math.floor(inputAgeMs)), max);

/**
 * Heartbeat клиента для своей активной сессии: `clientSeenAt = now`,
 * `lastInputAt = now - inputAgeMs` (не раньше уже записанного — вторая вкладка
 * без ввода не отодвигает время последнего ввода назад). `queueOnly` — клиент
 * только ждёт в очереди (вкладка открыта, не играет): обновляется только
 * `clientSeenAt`, и только пока сессия и правда `queued` — `lastInputAt` не
 * трогается вовсе (нет ввода, который можно было бы записать). Сессия уже не
 * `queued` (ушла дальше, пока клиент ещё слал `queueOnly`) — не ошибка, просто
 * ничего не обновляется, сессия своя и активна. Нет такой активной сессии —
 * false.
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

/**
 * Выражение `stop_requested_at = coalesce(stop_requested_at, now)` (первый
 * запрос не перезаписывается) — общее для `stopSession` здесь и `setBlocked`
 * в `apps/api/src/admin/users.ts` (там блокировка останавливает активные
 * сессии той же логикой).
 */
export const requestStopAt = (now: Date): SQL =>
  sql`coalesce(${sessions.stopRequestedAt}, ${now.toISOString()}::timestamptz)`;

/**
 * Общая логика остановки: сессия найдена под `extraCondition` (например,
 * владелец) — активной выставляется `stopRequestedAt = coalesce(..., now)`
 * (первый запрос не перезаписывается), завершённой — ничего; формат id
 * неверный или по `extraCondition` сессии нет — `false`. `requestStop`
 * (игрок, свою сессию) и `adminStop` (админка, apps/api/src/admin/sessions.ts,
 * любую сессию, без проверки владельца) — её частные случаи.
 */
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

/**
 * Запрос остановки своей сессии: активной — `stopRequestedAt = now` (первый
 * запрос не перезаписывается), завершённой — ничего. Чужая/нет — false.
 */
export const requestStop = (
  userId: string,
  sessionId: string,
): Effect.Effect<boolean, never, Db> =>
  stopSession(sessionId, eq(sessions.userId, userId));

/**
 * Остановка любой сессии администратором (без проверки владельца) — та же
 * логика `stopRequestedAt`, что и у `requestStop`.
 */
export const adminStop = (
  sessionId: string,
): Effect.Effect<boolean, never, Db> => stopSession(sessionId, undefined);

/**
 * Адрес стрима сессии для прокси: только своя активная сессия с готовым
 * стримом, иначе undefined.
 */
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
