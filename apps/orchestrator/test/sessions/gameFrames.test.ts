import { describe, expect, it } from "bun:test";
import { Db, sessionGameFrames } from "@cg/db";
import { Effect } from "effect";
import type { AgentHubEvent } from "../../src/agents/AgentHub";
import { SessionRunner } from "../../src/sessions/SessionRunner";
import { connectWorker, insertSession, run, seedUsers } from "../support";

const frames = (workerId: string, sessionId: string): AgentHubEvent => ({
  _tag: "Report",
  workerId,
  report: { _tag: "GameFrames", sessionId, fps: 24.5, maxGapMs: 90 },
});

describe("game frames", () => {
  it("stores frames of the session's own worker only", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const runner = yield* SessionRunner;
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* connectWorker(fake, "w2", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
        });
        const now = new Date("2026-12-22T12:00:00Z");
        yield* runner.handle(frames("w1", "s1"), now);
        // Повтор отчёта с тем же временем не роняет обработчик.
        yield* runner.handle(frames("w1", "s1"), now);
        yield* runner.handle(frames("w2", "s1"), new Date(now.getTime() + 5));
        yield* runner.handle(frames("w1", "nope"), now);
        expect(yield* db.select().from(sessionGameFrames)).toEqual([
          { sessionId: "s1", at: now, fps: 24.5, maxGapMs: 90 },
        ]);
      }),
    ));
});
