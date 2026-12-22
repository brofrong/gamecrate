// Замеры стрима от плеера и их чтение для графика в админке.
import { describe, expect, it } from "bun:test";
import {
  Db,
  games,
  sessionGameFrames,
  sessions,
  sessionStreamPoints,
  user,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import type { StreamPoint } from "@cg/rpc";
import { asc } from "drizzle-orm";
import { Effect } from "effect";
import { sessionHealth } from "../../src/admin/sessionHealth";
import * as StreamHealth from "../../src/session/StreamHealth";

const now = new Date("2026-12-22T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

const point = (
  ageMs: number,
  patch: Partial<StreamPoint> = {},
): StreamPoint => ({
  ageMs,
  fps: 60,
  encodedFps: 60,
  lossPercent: 0,
  rttMs: 12,
  jitterMs: 4,
  decodeMs: 3,
  framesDropped: 0,
  mbps: 18,
  gpuPercent: 40,
  cpuPercent: 30,
  ...patch,
});

const run = <A, E>(effect: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(effect.pipe(Effect.provide(DbTest)));

const seed = Effect.gen(function* () {
  const db = yield* Db;
  yield* db.insert(user).values(
    ["alice", "bob"].map((id) => ({
      id,
      name: id,
      email: `${id}@example.test`,
    })),
  );
  yield* db.insert(games).values({ appId: 10, name: "Hades" });
  yield* db.insert(sessions).values([
    { id: "s1", userId: "alice", appId: 10, state: "playing" },
    { id: "s2", userId: "alice", appId: 10, state: "ended" },
  ]);
});

const stored = Effect.gen(function* () {
  const db = yield* Db;
  return yield* db
    .select()
    .from(sessionStreamPoints)
    .orderBy(asc(sessionStreamPoints.at));
});

describe("StreamHealth.record", () => {
  it("stores points by server time and returns the latest game frames", () =>
    run(
      Effect.gen(function* () {
        yield* seed;
        const db = yield* Db;
        yield* db.insert(sessionGameFrames).values([
          { sessionId: "s1", at: ago(9_000), fps: 60, maxGapMs: 18 },
          { sessionId: "s1", at: ago(4_000), fps: 24.5, maxGapMs: 90 },
        ]);
        const latest = yield* StreamHealth.record(
          "alice",
          "s1",
          [point(5_000, { lossPercent: 7 }), point(0)],
          now,
        );
        expect(latest).toEqual({ fps: 24.5, maxGapMs: 90 });
        const rows = yield* stored;
        expect(rows.map((row) => [row.at, row.lossPercent])).toEqual([
          [ago(5_000), 7],
          [now, 0],
        ]);
      }),
    ));

  it("a retried batch does not double the points", () =>
    run(
      Effect.gen(function* () {
        yield* seed;
        yield* StreamHealth.record(
          "alice",
          "s1",
          [point(5_000), point(0)],
          now,
        );
        // Ответ потерялся: те же точки приходят позже, но на секунду «моложе» из-за задержки.
        const later = new Date(now.getTime() + 5_000);
        yield* StreamHealth.record(
          "alice",
          "s1",
          [point(9_000), point(4_000), point(0)],
          later,
        );
        expect((yield* stored).map((row) => row.at)).toEqual([
          ago(5_000),
          now,
          later,
        ]);
      }),
    ));

  it("stale game frames are not returned", () =>
    run(
      Effect.gen(function* () {
        yield* seed;
        const db = yield* Db;
        yield* db
          .insert(sessionGameFrames)
          .values({ sessionId: "s1", at: ago(60_000), fps: 20, maxGapMs: 90 });
        expect(yield* StreamHealth.record("alice", "s1", [], now)).toBeNull();
      }),
    ));

  it("rejects someone else's, finished and unknown sessions", () =>
    run(
      Effect.gen(function* () {
        yield* seed;
        for (const [userId, sessionId] of [
          ["bob", "s1"],
          ["alice", "s2"],
          ["alice", "nope"],
        ] as const)
          expect(
            yield* StreamHealth.record(userId, sessionId, [point(0)], now),
          ).toBeUndefined();
        expect(yield* stored).toEqual([]);
      }),
    ));
});

describe("admin.sessions.health", () => {
  it("returns both series of one session in order", () =>
    run(
      Effect.gen(function* () {
        yield* seed;
        const db = yield* Db;
        yield* StreamHealth.record(
          "alice",
          "s1",
          [point(5_000), point(0)],
          now,
        );
        yield* db.insert(sessionGameFrames).values([
          { sessionId: "s1", at: now, fps: 30, maxGapMs: 40 },
          { sessionId: "s1", at: ago(5_000), fps: 60, maxGapMs: 18 },
          { sessionId: "s2", at: now, fps: 10, maxGapMs: 400 },
        ]);
        const health = yield* sessionHealth("s1");
        const { ageMs: _, ...measures } = point(0);
        expect(health.stream).toEqual([
          { at: ago(5_000).toISOString(), ...measures },
          { at: now.toISOString(), ...measures },
        ]);
        expect(health.game).toEqual([
          { at: ago(5_000).toISOString(), fps: 60, maxGapMs: 18 },
          { at: now.toISOString(), fps: 30, maxGapMs: 40 },
        ]);
        expect(yield* sessionHealth("nope")).toEqual({ stream: [], game: [] });
      }),
    ));
});
