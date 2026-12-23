// Фоновый проход: собирает факты, которых задним числом не узнать, и выдаёт ачивки игравшим.
import type { Db } from "@cg/db";
import { Cause, Context, DateTime, Effect, Layer, Schedule } from "effect";
import { crateTop } from "../library/CrateTop";
import type { SteamApi } from "../steam/SteamApi";
import type { SteamOpenData } from "../steam/SteamOpenData";
import type { SteamStoreApi } from "../steam/SteamStoreApi";
import * as AchievementRepo from "./AchievementRepo";
import type { DueSession } from "./AchievementRepo";
import { Achievements } from "./Achievements";
import * as LiveFacts from "./LiveFacts";
import { MINUTE } from "./localTime";
import * as SteamFacts from "./SteamFacts";

const PLAYERS_AT_ONCE = 4;

/** Steam не ответил на запрос библиотеки: чаще спрашивать нельзя, иначе упрёмся в его лимит. */
const BASELINE_RETRY = MINUTE;

const logFailure =
  (message: string) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A | void, never, R> =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError(message, Cause.pretty(cause)),
      ),
    );

export class AchievementSweep extends Context.Service<
  AchievementSweep,
  {
    /** Раз в минуту: играющие сейчас и доигравшие с прошлого раза. */
    readonly pass: (now: Date) => Effect.Effect<void>;
    /** Библиотека до запуска: чаще прохода, пока Steam не досчитал в неё эту сессию. */
    readonly prepare: (now: Date) => Effect.Effect<void>;
  }
>()("@cg/api/AchievementSweep") {
  static readonly make: Effect.Effect<
    AchievementSweep["Service"],
    never,
    Achievements | Db | SteamApi | SteamOpenData | SteamStoreApi
  > = Effect.gen(function* () {
    const achievements = yield* Achievements;
    const context = yield* Effect.context<
      Db | SteamApi | SteamOpenData | SteamStoreApi
    >();
    const prepared = new Set<string>();
    const triedAt = new Map<string, Date>();
    const polledAt = new Map<string, Date>();

    const forget = (
      ids: Set<string> | Map<string, Date>,
      due: ReadonlyArray<DueSession>,
    ) => {
      const alive = new Set(due.map(({ sessionId }) => sessionId));
      for (const id of [...ids.keys()]) if (!alive.has(id)) ids.delete(id);
    };

    const collect = (
      session: DueSession,
      trending: ReadonlySet<number>,
      now: Date,
    ) =>
      Effect.gen(function* () {
        yield* LiveFacts.record(session, trending, now);
        yield* SteamFacts.details(session.appId, now);
        if (
          !SteamFacts.unlocksDue(session, polledAt.get(session.sessionId), now)
        )
          return;
        yield* SteamFacts.horror(session, now);
        yield* SteamFacts.unlocks(session, achievements.start, now);
        polledAt.set(session.sessionId, now);
      });

    const pass = (now: Date) =>
      Effect.gen(function* () {
        const due = yield* AchievementRepo.dueSessions(achievements.start);
        forget(polledAt, due);
        if (due.length === 0) return;
        const trending = new Set(
          due.some(({ state }) => state === "playing")
            ? (yield* crateTop(now)).map(({ appId }) => appId)
            : [],
        );
        yield* Effect.forEach(
          Map.groupBy(due, ({ userId }) => userId),
          ([userId, sessions]) =>
            Effect.gen(function* () {
              yield* Effect.forEach(
                sessions,
                (session) => collect(session, trending, now),
                { discard: true },
              );
              yield* achievements.check(userId, now);
              // Последним: после ошибки следующий проход возьмёт игрока снова.
              yield* AchievementRepo.markChecked(userId, now);
            }).pipe(
              logFailure("Achievement check failed"),
              Effect.annotateLogs({ userId }),
            ),
          { concurrency: PLAYERS_AT_ONCE, discard: true },
        );
      }).pipe(
        logFailure("Achievement pass failed"),
        Effect.provide(context),
        Effect.withSpan("AchievementSweep.pass"),
      );

    const prepare = (now: Date) =>
      Effect.gen(function* () {
        const due = yield* AchievementRepo.dueSessions(achievements.start);
        forget(prepared, due);
        forget(triedAt, due);
        yield* Effect.forEach(
          due.filter(
            ({ active, sessionId }) =>
              active &&
              !prepared.has(sessionId) &&
              now.getTime() - (triedAt.get(sessionId)?.getTime() ?? 0) >=
                BASELINE_RETRY,
          ),
          (session) =>
            SteamFacts.baseline(session, now).pipe(
              Effect.tap((done) =>
                Effect.sync(() => {
                  if (done) prepared.add(session.sessionId);
                  else triedAt.set(session.sessionId, now);
                }),
              ),
              logFailure("Achievement baseline failed"),
              Effect.annotateLogs({ userId: session.userId }),
            ),
          { concurrency: PLAYERS_AT_ONCE, discard: true },
        );
      }).pipe(
        logFailure("Achievement baseline pass failed"),
        Effect.provide(context),
        Effect.withSpan("AchievementSweep.prepare"),
      );

    return AchievementSweep.of({ pass, prepare });
  });

  static readonly layer: Layer.Layer<
    AchievementSweep,
    never,
    Achievements | Db | SteamApi | SteamOpenData | SteamStoreApi
  > = Layer.effect(
    AchievementSweep,
    Effect.gen(function* () {
      const sweep = yield* AchievementSweep.make;
      yield* DateTime.nowAsDate.pipe(
        Effect.flatMap(sweep.pass),
        Effect.repeat(Schedule.fixed("1 minute")),
        Effect.forkScoped,
      );
      yield* DateTime.nowAsDate.pipe(
        Effect.flatMap(sweep.prepare),
        Effect.repeat(Schedule.fixed("10 seconds")),
        Effect.forkScoped,
      );
      return sweep;
    }),
  );
}
