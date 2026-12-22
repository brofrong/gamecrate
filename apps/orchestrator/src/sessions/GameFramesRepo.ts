import { Db, sessionGameFrames, sessions } from "@cg/db";
import type { AgentReport } from "@cg/rpc";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";

type GameFramesReport = Extract<AgentReport, { _tag: "GameFrames" }>;

/** Отчёт о сессии не с этого воркера игнорируется. */
export const insertFrames = (
  workerId: string,
  report: GameFramesReport,
  now: Date,
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [own] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(eq(sessions.id, report.sessionId), eq(sessions.workerId, workerId)),
      );
    if (own === undefined) return;
    yield* db
      .insert(sessionGameFrames)
      .values({
        sessionId: report.sessionId,
        at: now,
        fps: report.fps,
        maxGapMs: report.maxGapMs,
      })
      .onConflictDoNothing();
  });
