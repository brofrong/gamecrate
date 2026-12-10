import {
  Db,
  loadBalance,
  minuteCredits,
  tariffGrants,
  tariffs,
  user,
} from "@cg/db";
import type { AdminUserPlan } from "@cg/rpc";
import { and, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Effect } from "effect";
import { loadEffectiveTariff } from "./tariffs";

/** `user` под другим именем — админ, выдавший тариф или минуты. */
const granter = alias(user, "granter");

/** Должно совпадать с условием `currentTariff` в `@cg/db`. */
const activeGrant = (userId: string, now: Date) =>
  and(
    eq(tariffGrants.userId, userId),
    lte(tariffGrants.startsAt, now),
    or(isNull(tariffGrants.endsAt), gt(tariffGrants.endsAt, now)),
  );

export const loadUserPlan = (
  userId: string,
  now: Date,
): Effect.Effect<AdminUserPlan | null, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [found] = yield* db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    if (found === undefined) return null;

    const balance = yield* loadBalance(userId, now);
    const tariff = yield* loadEffectiveTariff(balance.tariff.id);

    const grantRows = yield* db
      .select({
        id: tariffGrants.id,
        tariffName: tariffs.name,
        startsAt: tariffGrants.startsAt,
        endsAt: tariffGrants.endsAt,
        grantedBy: granter.name,
      })
      .from(tariffGrants)
      .innerJoin(tariffs, eq(tariffGrants.tariffId, tariffs.id))
      .leftJoin(granter, eq(tariffGrants.grantedBy, granter.id))
      .where(eq(tariffGrants.userId, userId))
      .orderBy(desc(tariffGrants.startsAt));

    const creditRows = yield* db
      .select({
        id: minuteCredits.id,
        minutes: minuteCredits.minutes,
        comment: minuteCredits.comment,
        createdAt: minuteCredits.createdAt,
        grantedBy: granter.name,
      })
      .from(minuteCredits)
      .leftJoin(granter, eq(minuteCredits.grantedBy, granter.id))
      .where(eq(minuteCredits.userId, userId))
      .orderBy(desc(minuteCredits.createdAt));

    const remainingMinutes =
      balance.remainingMs === null
        ? null
        : Math.max(0, Math.floor(balance.remainingMs / 60_000));

    return {
      tariff,
      grantEndsAt: balance.grantEndsAt?.toISOString() ?? null,
      periodEndsAt: balance.periodEndsAt.toISOString(),
      remainingMinutes,
      grants: grantRows.map((g) => ({
        id: g.id,
        tariffName: g.tariffName,
        startsAt: g.startsAt.toISOString(),
        endsAt: g.endsAt?.toISOString() ?? null,
        grantedBy: g.grantedBy,
      })),
      credits: creditRows.map((c) => ({
        id: c.id,
        minutes: c.minutes,
        comment: c.comment,
        createdAt: c.createdAt.toISOString(),
        grantedBy: c.grantedBy,
      })),
    };
  }).pipe(Effect.orDie);

/**
 * Новая выдача заменяет действующую. Лок строки пользователя первым делом:
 * без него два конкурентных вызова оба не видят действующей выдачи и оставляют
 * две открытые.
 */
export const grantTariff = (
  userId: string,
  tariffId: string,
  endsAt: Date | null,
  grantedBy: string,
  now: Date,
): Effect.Effect<"ok" | "notFound" | "archived" | "badEnd", never, Db> =>
  Effect.gen(function* () {
    if (endsAt !== null && endsAt.getTime() <= now.getTime()) {
      return "badEnd" as const;
    }
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const [userRow] = yield* db
          .select({ id: user.id })
          .from(user)
          .where(eq(user.id, userId))
          .for("update");
        if (userRow === undefined) return "notFound" as const;

        const [tariffRow] = yield* db
          .select({ archivedAt: tariffs.archivedAt })
          .from(tariffs)
          .where(eq(tariffs.id, tariffId));
        if (tariffRow === undefined) return "notFound" as const;
        if (tariffRow.archivedAt !== null) return "archived" as const;

        yield* db
          .update(tariffGrants)
          .set({ endsAt: now })
          .where(activeGrant(userId, now));

        yield* db.insert(tariffGrants).values({
          id: crypto.randomUUID(),
          userId,
          tariffId,
          startsAt: now,
          endsAt,
          grantedBy,
        });
        return "ok" as const;
      }),
    );
  }).pipe(Effect.orDie);

/** После снятия действует тариф по умолчанию. */
export const revokeTariff = (
  userId: string,
  now: Date,
): Effect.Effect<"ok" | "none", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(tariffGrants)
      .set({ endsAt: now })
      .where(activeGrant(userId, now))
      .returning({ id: tariffGrants.id });
    return updated.length > 0 ? ("ok" as const) : ("none" as const);
  }).pipe(Effect.orDie);

/** Ручное начисление сверх тарифа не сгорает никогда. */
export const addMinutes = (
  userId: string,
  minutes: number,
  comment: string,
  grantedBy: string,
  now: Date,
): Effect.Effect<"ok" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [userRow] = yield* db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    if (userRow === undefined) return "notFound" as const;

    yield* db.insert(minuteCredits).values({
      id: crypto.randomUUID(),
      userId,
      minutes,
      comment,
      grantedBy,
      createdAt: now,
    });
    return "ok" as const;
  }).pipe(Effect.orDie);
