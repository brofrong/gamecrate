import { Db, sessionGameFrames, sessionStreamPoints } from "@cg/db";
import type { SessionHealth } from "@cg/rpc";
import { asc, eq } from "drizzle-orm";
import { Effect } from "effect";

/** Ряды для графика сессии; время — ISO. */
export const sessionHealth = (
  sessionId: string,
): Effect.Effect<SessionHealth, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const stream = yield* db
      .select()
      .from(sessionStreamPoints)
      .where(eq(sessionStreamPoints.sessionId, sessionId))
      .orderBy(asc(sessionStreamPoints.at));
    const game = yield* db
      .select()
      .from(sessionGameFrames)
      .where(eq(sessionGameFrames.sessionId, sessionId))
      .orderBy(asc(sessionGameFrames.at));
    return {
      stream: stream.map(({ sessionId: _, at, ...measures }) => ({
        at: at.toISOString(),
        ...measures,
      })),
      game: game.map(({ at, fps, maxGapMs }) => ({
        at: at.toISOString(),
        fps,
        maxGapMs,
      })),
    };
  }).pipe(Effect.orDie);
