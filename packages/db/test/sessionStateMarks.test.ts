import { describe, expect, it } from "bun:test";
import { asc, eq } from "drizzle-orm";
import { Effect } from "effect";
import {
  Db,
  games,
  sessions,
  sessionStateMarks,
  user,
  type SessionState,
} from "../src/index";
import { DbTest } from "./testDb";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const seed = (db: Db["Service"]) =>
  Effect.gen(function* () {
    yield* db.insert(user).values({
      id: "u1",
      name: "n",
      email: "u1@steam.invalid",
      emailVerified: false,
    });
    yield* db.insert(games).values({ appId: 570, name: "Dota 2" });
  });

const marks = (db: Db["Service"], sessionId: string) =>
  db
    .select({ state: sessionStateMarks.state, at: sessionStateMarks.at })
    .from(sessionStateMarks)
    .where(eq(sessionStateMarks.sessionId, sessionId))
    .orderBy(asc(sessionStateMarks.at), asc(sessionStateMarks.id));

const setState = (db: Db["Service"], id: string, state: SessionState) =>
  db.update(sessions).set({ state }).where(eq(sessions.id, id));

describe("session_state_marks", () => {
  it("insert of a session writes a queued mark at created_at", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seed(db);
        const id = crypto.randomUUID();
        const createdAt = new Date("2026-12-01T10:00:00Z");
        yield* db
          .insert(sessions)
          .values({ id, userId: "u1", appId: 570, createdAt });

        expect(yield* marks(db, id)).toEqual([
          { state: "queued", at: createdAt },
        ]);
      }),
    ));

  it("state change writes a mark, other updates do not", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seed(db);
        const id = crypto.randomUUID();
        yield* db.insert(sessions).values({ id, userId: "u1", appId: 570 });

        yield* setState(db, id, "installing");
        expect(yield* marks(db, id)).toHaveLength(2);

        yield* db
          .update(sessions)
          .set({ clientSeenAt: new Date(), queueCloudSince: new Date() })
          .where(eq(sessions.id, id));
        yield* setState(db, id, "installing");
        expect(yield* marks(db, id)).toHaveLength(2);
      }),
    ));

  it("repeated states are kept in order", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seed(db);
        const id = crypto.randomUUID();
        yield* db.insert(sessions).values({ id, userId: "u1", appId: 570 });

        const path: ReadonlyArray<SessionState> = [
          "installing",
          "queued",
          "starting",
          "queued",
          "starting",
          "playing",
          "ended",
        ];
        for (const state of path) yield* setState(db, id, state);

        const rows = yield* marks(db, id);
        expect(rows.map((r) => r.state)).toEqual(["queued", ...path]);
      }),
    ));

  it("marks are deleted with the session", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seed(db);
        const id = crypto.randomUUID();
        yield* db.insert(sessions).values({ id, userId: "u1", appId: 570 });
        yield* setState(db, id, "starting");

        yield* db.delete(sessions).where(eq(sessions.id, id));
        expect(yield* marks(db, id)).toEqual([]);
      }),
    ));
});
