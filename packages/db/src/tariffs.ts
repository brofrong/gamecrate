// Тариф, остаток минут и лимит сессии из БД; арифметика — в `computeBalance`
// (`minutes.ts`).
import { and, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import { Effect } from "effect";
import { Db } from "./Db";
import {
  type Balance,
  computeBalance,
  FALLBACK_TARIFF,
  type Credit,
  type GrantSpan,
  type TariffLimits,
  type Usage,
} from "./minutes";
import {
  minuteCredits,
  playSegments,
  tariffGrants,
  tariffs,
  user,
  type TariffRow,
} from "./schema";

export const toLimits = (row: TariffRow): TariffLimits => ({
  id: row.id,
  name: row.name,
  queuePriority: row.queuePriority,
  monthlyMinutes: row.monthlyMinutes,
  rollover: row.rollover,
  maxResolution: row.maxResolution,
  maxBitrateMbps: row.maxBitrateMbps,
  maxSessionMinutes: row.maxSessionMinutes,
});

/**
 * Строки может не быть (админка удаляет её без замены) — тогда `FALLBACK_TARIFF`,
 * а не ошибка: игру никогда не запрещаем.
 */
export const defaultTariff = (): Effect.Effect<TariffLimits, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(tariffs)
      .where(eq(tariffs.isDefault, true))
      .limit(1);
    return row ? toLimits(row) : FALLBACK_TARIFF;
  }).pipe(Effect.orDie);

export const currentTariff = (
  userId: string,
  now: Date,
): Effect.Effect<TariffLimits, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ tariff: tariffs })
      .from(tariffGrants)
      .innerJoin(tariffs, eq(tariffGrants.tariffId, tariffs.id))
      .where(
        and(
          eq(tariffGrants.userId, userId),
          lte(tariffGrants.startsAt, now),
          or(isNull(tariffGrants.endsAt), gt(tariffGrants.endsAt, now)),
        ),
      )
      .orderBy(desc(tariffGrants.startsAt))
      .limit(1);
    return row ? toLimits(row.tariff) : yield* defaultTariff();
  }).pipe(Effect.orDie);

/**
 * Конец открытого отрезка не обрезается по `now` — это делает `computeBalance`.
 * Пользователя нет (не должно случаться) — якорь полос `now`, чтобы не упасть.
 */
export const loadBalance = (
  userId: string,
  now: Date,
): Effect.Effect<Balance, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [userRow] = yield* db
      .select({ createdAt: user.createdAt })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    const grantRows = yield* db
      .select({
        tariff: tariffs,
        startsAt: tariffGrants.startsAt,
        endsAt: tariffGrants.endsAt,
      })
      .from(tariffGrants)
      .innerJoin(tariffs, eq(tariffGrants.tariffId, tariffs.id))
      .where(eq(tariffGrants.userId, userId));
    const creditRows = yield* db
      .select({ minutes: minuteCredits.minutes, at: minuteCredits.createdAt })
      .from(minuteCredits)
      .where(eq(minuteCredits.userId, userId));
    const segmentRows = yield* db
      .select({
        startedAt: playSegments.startedAt,
        endedAt: playSegments.endedAt,
      })
      .from(playSegments)
      .where(
        and(eq(playSegments.userId, userId), eq(playSegments.billable, true)),
      );
    const fallback = yield* defaultTariff();

    const grants: ReadonlyArray<GrantSpan> = grantRows.map((g) => ({
      tariff: toLimits(g.tariff),
      startsAt: g.startsAt,
      endsAt: g.endsAt,
    }));
    const credits: ReadonlyArray<Credit> = creditRows.map((c) => ({
      minutes: c.minutes,
      at: c.at,
    }));
    const usage: ReadonlyArray<Usage> = segmentRows.map((s) => ({
      startedAt: s.startedAt,
      endedAt: new Date(Math.max(s.endedAt.getTime(), s.startedAt.getTime())),
    }));

    return computeBalance({
      userCreatedAt: userRow?.createdAt ?? now,
      defaultTariff: fallback,
      grants,
      credits,
      usage,
      now,
    });
  }).pipe(Effect.orDie);

export type LimitReason = "minutes" | "session_length";

export type SessionLimit = {
  readonly remainingMs: number;
  readonly reason: LimitReason;
};

/**
 * Меньший из остатков минут и длины сессии; `null` — оба безлимитны. При
 * равенстве — `"minutes"`.
 */
export const sessionLimit = (
  userId: string,
  sessionId: string,
  now: Date,
): Effect.Effect<SessionLimit | null, never, Db> =>
  Effect.gen(function* () {
    // Горячий путь (каждый тик оркестратора и `session.watch`): безлимит
    // отсекается без загрузки истории. Выдачи не пересекаются, поэтому
    // `currentTariff` — тот же тариф, что выбрал бы `computeBalance`.
    const tariff = yield* currentTariff(userId, now);
    if (tariff.monthlyMinutes === null && tariff.maxSessionMinutes === null) {
      return null;
    }

    const balance = yield* loadBalance(userId, now);
    const maxSessionMinutes = balance.tariff.maxSessionMinutes;

    if (maxSessionMinutes === null) {
      return balance.remainingMs === null
        ? null
        : { remainingMs: balance.remainingMs, reason: "minutes" as const };
    }

    const db = yield* Db;
    const segmentRows = yield* db
      .select({
        startedAt: playSegments.startedAt,
        endedAt: playSegments.endedAt,
      })
      .from(playSegments)
      .where(
        and(
          eq(playSegments.sessionId, sessionId),
          eq(playSegments.billable, true),
        ),
      );
    const usedMs = segmentRows.reduce((sum, s) => {
      const end = Math.min(
        Math.max(s.endedAt.getTime(), s.startedAt.getTime()),
        now.getTime(),
      );
      return sum + Math.max(0, end - s.startedAt.getTime());
    }, 0);
    const sessionRemainingMs = maxSessionMinutes * 60_000 - usedMs;

    if (balance.remainingMs === null) {
      return {
        remainingMs: sessionRemainingMs,
        reason: "session_length" as const,
      };
    }
    return sessionRemainingMs < balance.remainingMs
      ? { remainingMs: sessionRemainingMs, reason: "session_length" as const }
      : { remainingMs: balance.remainingMs, reason: "minutes" as const };
  }).pipe(Effect.orDie);
