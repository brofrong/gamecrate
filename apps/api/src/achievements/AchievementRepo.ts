import {
  type AchievementFactKind,
  achievementFacts,
  achievementPlayers,
  Db,
  isActive,
  playSegments,
  sessions,
  settings,
  user,
  userAchievements,
} from "@cg/db";
import { type AchievementId, achievementIds } from "@cg/rpc";
import {
  and,
  count,
  countDistinct,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { Effect, Schema } from "effect";
import { MINUTE, safeTimeZone } from "./localTime";

const startedAtKey = "achievementsStartedAt";

const decodeStart = Schema.decodeUnknownSync(Schema.String);

/** Момент, с которого все начинают с нуля; пишет первый запуск версии с ачивками. */
export const startedAt = (now: Date): Effect.Effect<Date, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(settings)
      .values({ key: startedAtKey, value: now.toISOString() })
      .onConflictDoNothing();
    const [row] = yield* db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, startedAtKey));
    return new Date(decodeStart(row?.value));
  }).pipe(Effect.orDie);

/** Сессии, закончившиеся раньше, прошлые проходы уже видели. */
export const seenUntil = (
  userId: string,
): Effect.Effect<Date | null, never, Db> =>
  Db.use((db) =>
    db
      .select({ checkedAt: achievementPlayers.checkedAt })
      .from(achievementPlayers)
      .where(eq(achievementPlayers.userId, userId)),
  ).pipe(
    Effect.map(([row]) =>
      row?.checkedAt ? new Date(row.checkedAt.getTime() - RECHECK_MS) : null,
    ),
    Effect.orDie,
  );

export const timeZoneOf = (userId: string): Effect.Effect<string, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ timeZone: achievementPlayers.timeZone })
      .from(achievementPlayers)
      .where(eq(achievementPlayers.userId, userId));
    return safeTimeZone(row?.timeZone ?? null);
  }).pipe(Effect.orDie);

export const rememberTimeZone = (
  userId: string,
  timeZone: string,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    if (safeTimeZone(timeZone) !== timeZone) return;
    const db = yield* Db;
    yield* db
      .insert(achievementPlayers)
      .values({ userId, timeZone })
      .onConflictDoUpdate({
        target: achievementPlayers.userId,
        set: { timeZone },
        setWhere: sql`${achievementPlayers.timeZone} is distinct from ${timeZone}`,
      });
  }).pipe(Effect.orDie);

export const markChecked = (
  userId: string,
  checkedAt: Date,
): Effect.Effect<void, never, Db> =>
  Db.use((db) =>
    db
      .insert(achievementPlayers)
      .values({ userId, checkedAt })
      .onConflictDoUpdate({
        target: achievementPlayers.userId,
        set: { checkedAt },
      }),
  ).pipe(Effect.orDie, Effect.asVoid);

export type Earned = {
  readonly earnedAt: Date;
  readonly openedAt: Date | null;
};

export const earned = (
  userId: string,
): Effect.Effect<ReadonlyMap<string, Earned>, never, Db> =>
  Db.use((db) =>
    db
      .select({
        id: userAchievements.achievementId,
        earnedAt: userAchievements.earnedAt,
        openedAt: userAchievements.openedAt,
      })
      .from(userAchievements)
      .where(eq(userAchievements.userId, userId)),
  ).pipe(
    Effect.map(
      (rows) =>
        new Map(
          rows.map(({ id, earnedAt, openedAt }) => [
            id,
            { earnedAt, openedAt },
          ]),
        ),
    ),
    Effect.orDie,
  );

/** Возвращает только то, чего у игрока не было: проходы могут идти одновременно. */
export const award = (
  userId: string,
  ids: ReadonlyArray<AchievementId>,
  now: Date,
): Effect.Effect<ReadonlyArray<string>, never, Db> =>
  Effect.gen(function* () {
    if (ids.length === 0) return [];
    const db = yield* Db;
    const rows = yield* db
      .insert(userAchievements)
      .values(
        ids.map((achievementId) => ({ userId, achievementId, earnedAt: now })),
      )
      .onConflictDoNothing()
      .returning({ id: userAchievements.achievementId });
    return rows.map(({ id }) => id);
  }).pipe(Effect.orDie);

/** Дата получения; `undefined` — такой у игрока нет. */
export const open = (
  userId: string,
  id: string,
  now: Date,
): Effect.Effect<Date | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .update(userAchievements)
      .set({
        openedAt: sql`coalesce(${userAchievements.openedAt}, ${now.toISOString()}::timestamptz)`,
      })
      .where(
        and(
          eq(userAchievements.userId, userId),
          eq(userAchievements.achievementId, id),
        ),
      )
      .returning({ earnedAt: userAchievements.earnedAt });
    return row?.earnedAt;
  }).pipe(Effect.orDie);

export const unopened = (userId: string): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ value: count() })
      .from(userAchievements)
      .where(
        and(
          eq(userAchievements.userId, userId),
          isNull(userAchievements.openedAt),
          // Старая версия после отката не покажет ачивку, которой не знает, — и точку тоже.
          inArray(userAchievements.achievementId, [...achievementIds]),
        ),
      );
    return row?.value ?? 0;
  }).pipe(Effect.orDie);

export type Fact = {
  readonly userId: string;
  readonly kind: AchievementFactKind;
  readonly item: string;
  readonly at: Date;
};

export const addFacts = (
  facts: ReadonlyArray<Fact>,
): Effect.Effect<void, never, Db> =>
  facts.length === 0
    ? Effect.void
    : Db.use((db) =>
        db
          .insert(achievementFacts)
          .values([...facts])
          .onConflictDoNothing(),
      ).pipe(Effect.orDie, Effect.asVoid);

export type DueSession = {
  readonly userId: string;
  readonly steamId: string | null;
  readonly sessionId: string;
  readonly appId: number;
  readonly state: (typeof sessions.$inferSelect)["state"];
  readonly active: boolean;
  readonly createdAt: Date;
  readonly endedAt: Date | null;
};

/** Запас закрывает повторный опрос Steam через пять минут после игры. */
const RECHECK_MS = 7 * MINUTE;

/**
 * Активные сессии и закончившиеся после прошлого прохода игрока: по `checkedAt` проход находит и
 * тех, кто доиграл, пока api не работал.
 */
export const dueSessions = (
  start: Date,
): Effect.Effect<ReadonlyArray<DueSession>, never, Db> =>
  Db.use((db) =>
    db
      .select({
        userId: sessions.userId,
        steamId: user.steamId,
        sessionId: sessions.id,
        appId: sessions.appId,
        state: sessions.state,
        active: sql<boolean>`${isActive}`,
        createdAt: sessions.createdAt,
        endedAt: sessions.endedAt,
      })
      .from(sessions)
      .innerJoin(user, eq(sessions.userId, user.id))
      .leftJoin(
        achievementPlayers,
        eq(achievementPlayers.userId, sessions.userId),
      )
      .where(
        or(
          isActive,
          and(
            gte(sessions.endedAt, start),
            gte(
              sessions.endedAt,
              sql`coalesce(${achievementPlayers.checkedAt} - make_interval(secs => ${RECHECK_MS / 1000}), ${start.toISOString()}::timestamptz)`,
            ),
          ),
        ),
      )
      .orderBy(desc(sessions.createdAt)),
  ).pipe(Effect.orDie);

/** Меньше — доля случайна и выдаёт, кто что получил. */
const MIN_PLAYERS = 20;

/** Процент игравших после старта, у кого ачивка есть; `null` — игравших мало. */
export const shares = (
  start: Date,
): Effect.Effect<ReadonlyMap<string, number> | null, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [players] = yield* db
      .select({ value: countDistinct(playSegments.userId) })
      .from(playSegments)
      .where(
        and(eq(playSegments.billable, true), gte(playSegments.endedAt, start)),
      );
    const total = players?.value ?? 0;
    if (total < MIN_PLAYERS) return null;
    const rows = yield* db
      .select({ id: userAchievements.achievementId, owners: count() })
      .from(userAchievements)
      .groupBy(userAchievements.achievementId);
    return new Map(
      // Привязка Steam засчитывается и тем, кто ещё не играл: больше 100 % не бывает.
      rows.map(({ id, owners }) => [
        id,
        Math.min(100, Math.round((1000 * owners) / total) / 10),
      ]),
    );
  }).pipe(Effect.orDie);
