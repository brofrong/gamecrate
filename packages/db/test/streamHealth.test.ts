import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import {
  Db,
  games,
  pruneStreamHealth,
  sessionGameFrames,
  sessions,
  sessionStreamPoints,
  user,
} from "../src";
import { DbTest } from "./testDb";

describe("pruneStreamHealth", () => {
  it("drops points older than 30 days from both tables", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db
          .insert(user)
          .values({ id: "u1", name: "u1", email: "u1@example.test" });
        yield* db.insert(games).values({ appId: 10, name: "Hades" });
        yield* db
          .insert(sessions)
          .values({ id: "s1", userId: "u1", appId: 10, state: "ended" });
        const old = new Date("2026-11-21T11:59:00Z");
        const fresh = new Date("2026-11-22T12:01:00Z");
        for (const at of [old, fresh]) {
          yield* db.insert(sessionStreamPoints).values({ sessionId: "s1", at });
          yield* db
            .insert(sessionGameFrames)
            .values({ sessionId: "s1", at, fps: 60, maxGapMs: 17 });
        }
        expect(
          yield* pruneStreamHealth(new Date("2026-12-22T12:00:00Z")),
        ).toBe(2);
        const left = (yield* db.select().from(sessionStreamPoints)).concat();
        expect(left.map((row) => row.at)).toEqual([fresh]);
        const frames = yield* db.select().from(sessionGameFrames);
        expect(frames.map((row) => row.at)).toEqual([fresh]);
      }).pipe(Effect.provide(DbTest)),
    ));
});
