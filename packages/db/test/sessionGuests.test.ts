import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { Effect, Exit, Option, Queue } from "effect";
import { Db, games, sessionGuests, sessions, user } from "../src/index";
import { DbTest } from "./testDb";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const insertUser = (db: Db["Service"], id: string) =>
  db.insert(user).values({
    id,
    name: "n",
    email: `${id}@steam.invalid`,
    emailVerified: false,
  });

const insertGame = (db: Db["Service"]) =>
  db.insert(games).values({ appId: 570, name: "Dota 2" });

/** Готовит пользователя, игру и сессию, возвращает id сессии. */
const insertSession = (db: Db["Service"]) =>
  Effect.gen(function* () {
    yield* insertUser(db, "u1");
    yield* insertGame(db);
    const id = crypto.randomUUID();
    yield* db.insert(sessions).values({ id, userId: "u1", appId: 570 });
    return id;
  });

const guestValues = (
  sessionId: string,
  overrides: Record<string, unknown>,
) => ({
  id: crypto.randomUUID(),
  sessionId,
  name: "Гость",
  secretHash: "h",
  streamToken: crypto.randomUUID(),
  ...overrides,
});

describe("sessionGuests", () => {
  it("second guest with the same slot in a session violates unique index", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const sessionId = yield* insertSession(db);

        yield* db
          .insert(sessionGuests)
          .values(guestValues(sessionId, { slot: 2 }));

        const result = yield* db
          .insert(sessionGuests)
          .values(guestValues(sessionId, { slot: 2 }))
          .pipe(Effect.exit);

        expect(Exit.isFailure(result)).toBe(true);
      }),
    ));

  it("a kicked guest's slot can be taken by another guest", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const sessionId = yield* insertSession(db);

        yield* db
          .insert(sessionGuests)
          .values(guestValues(sessionId, { slot: 2, kickedAt: new Date() }));

        yield* db
          .insert(sessionGuests)
          .values(guestValues(sessionId, { slot: 2 }));

        const rows = yield* db
          .select()
          .from(sessionGuests)
          .where(eq(sessionGuests.sessionId, sessionId));
        expect(rows).toHaveLength(2);
      }),
    ));

  it("mk_control on two non-kicked guests of the same session violates unique index", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const sessionId = yield* insertSession(db);

        yield* db
          .insert(sessionGuests)
          .values(guestValues(sessionId, { mkControl: true }));

        const result = yield* db
          .insert(sessionGuests)
          .values(guestValues(sessionId, { mkControl: true }))
          .pipe(Effect.exit);

        expect(Exit.isFailure(result)).toBe(true);
      }),
    ));

  it("slot 1 or 5 violates the check constraint", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const sessionId = yield* insertSession(db);

        const low = yield* db
          .insert(sessionGuests)
          .values(guestValues(sessionId, { slot: 1 }))
          .pipe(Effect.exit);
        expect(Exit.isFailure(low)).toBe(true);

        const high = yield* db
          .insert(sessionGuests)
          .values(guestValues(sessionId, { slot: 5 }))
          .pipe(Effect.exit);
        expect(Exit.isFailure(high)).toBe(true);
      }),
    ));

  it("deleting a session deletes its guests", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const sessionId = yield* insertSession(db);

        yield* db.insert(sessionGuests).values(guestValues(sessionId, {}));

        yield* db.delete(sessions).where(eq(sessions.id, sessionId));

        const rows = yield* db.select().from(sessionGuests);
        expect(rows).toHaveLength(0);
      }),
    ));

  it("access_version change emits session_access_changed with the session id; last_input_at does not", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const sessionId = yield* insertSession(db);

        yield* Effect.gen(function* () {
          const queue = yield* db.$client.listen("session_access_changed");

          yield* db
            .update(sessions)
            .set({ accessVersion: 1 })
            .where(eq(sessions.id, sessionId));
          const notification = yield* Queue.take(queue).pipe(
            Effect.timeout("2 seconds"),
          );
          expect(notification.payload).toBe(sessionId);

          yield* db
            .update(sessions)
            .set({ lastInputAt: new Date() })
            .where(eq(sessions.id, sessionId));
          const silent = yield* Queue.take(queue).pipe(
            Effect.timeoutOption("500 millis"),
          );
          expect(Option.isNone(silent)).toBe(true);
        }).pipe(Effect.scoped);
      }),
    ));

  it("insert and name/slot/mk_control/kicked_at changes emit session_changed with the session id; last_seen_at does not", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const sessionId = yield* insertSession(db);

        yield* Effect.gen(function* () {
          const queue = yield* db.$client.listen("session_changed");

          const guestId = crypto.randomUUID();
          yield* db
            .insert(sessionGuests)
            .values(guestValues(sessionId, { id: guestId }));
          const insertNotification = yield* Queue.take(queue).pipe(
            Effect.timeout("2 seconds"),
          );
          expect(insertNotification.payload).toBe(sessionId);

          for (const patch of [
            { name: "Вася" },
            { slot: 2 },
            { mkControl: true },
            { kickedAt: new Date() },
          ]) {
            yield* db
              .update(sessionGuests)
              .set(patch)
              .where(eq(sessionGuests.id, guestId));
            const notification = yield* Queue.take(queue).pipe(
              Effect.timeout("2 seconds"),
            );
            expect(notification.payload).toBe(sessionId);
          }

          yield* db
            .update(sessionGuests)
            .set({ lastSeenAt: new Date() })
            .where(eq(sessionGuests.id, guestId));
          const silent = yield* Queue.take(queue).pipe(
            Effect.timeoutOption("500 millis"),
          );
          expect(Option.isNone(silent)).toBe(true);
        }).pipe(Effect.scoped);
      }),
    ));
});
