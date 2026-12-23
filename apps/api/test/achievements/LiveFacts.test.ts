import { describe, expect, it } from "bun:test";
import { achievementFacts, Db, sessionGuests, sessions } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { Effect } from "effect";
import * as LiveFacts from "../../src/achievements/LiveFacts";
import { seedSession, seedUser, START } from "./seed";

const run = <A, E>(effect: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(effect.pipe(Effect.provide(DbTest)));

const NOW = new Date("2026-12-26T12:00:30Z");
const session = {
  userId: "u1",
  steamId: null,
  sessionId: "s",
  appId: 1,
  state: "playing" as const,
  active: true,
  createdAt: START,
  endedAt: null,
};

const guests = (seenSecondsAgo: ReadonlyArray<number | null>, kicked = false) =>
  Db.use((db) =>
    db.insert(sessionGuests).values(
      seenSecondsAgo.map((ago, i) => ({
        id: `g${i}`,
        sessionId: "s",
        name: "Гость",
        secretHash: `h${i}`,
        streamToken: `t${i}`,
        lastSeenAt: ago === null ? null : new Date(NOW.getTime() - ago * 1000),
        kickedAt: kicked ? NOW : null,
      })),
    ),
  );

const record = (
  prepare: Effect.Effect<unknown, unknown, Db>,
  state: "playing" | "starting" = "playing",
  now = NOW,
) =>
  run(
    Effect.gen(function* () {
      yield* seedUser("u1");
      yield* seedSession({
        id: "s",
        userId: "u1",
        appId: 1,
        state,
        createdAt: NOW,
      });
      yield* prepare;
      yield* LiveFacts.record({ ...session, state }, new Set(), now);
      const db = yield* Db;
      return (yield* db.select().from(achievementFacts))
        .map(({ kind, item }) => `${kind} ${item}`)
        .toSorted();
    }),
  );

describe("гости во время игры", () => {
  const minute = Math.floor(NOW.getTime() / 60_000);

  it("минута вместе и сколько их сразу", async () => {
    expect(await record(guests([1, 2, 3]))).toEqual([
      `guest-minute s:${minute}`,
      "guests-together 3",
    ]);
  });

  it("ушедшие, не заходившие и выгнанные не в счёт", async () => {
    expect(await record(guests([1, 2, 60, null]))).toEqual([
      `guest-minute s:${minute}`,
    ]);
    expect(await record(guests([1], true))).toEqual([]);
    expect(await record(Effect.void)).toEqual([]);
  });

  it("пока игра не идёт, минуты не копятся", async () => {
    expect(await record(guests([1]), "starting")).toEqual([]);
  });

  it("десять сразу — это и три", async () => {
    expect(await record(guests(Array.from({ length: 10 }, () => 1)))).toEqual([
      `guest-minute s:${minute}`,
      "guests-together 10",
      "guests-together 3",
    ]);
  });
});

describe("игра в тренде", () => {
  it("отмечает игру из топа, пока в неё играют", async () => {
    const kinds = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedSession({
          id: "s",
          userId: "u1",
          appId: 1,
          state: "playing",
          createdAt: NOW,
        });
        yield* LiveFacts.record(session, new Set([2]), NOW);
        yield* LiveFacts.record(
          { ...session, state: "starting" },
          new Set([1]),
          NOW,
        );
        const db = yield* Db;
        const before = yield* db.select().from(achievementFacts);
        yield* LiveFacts.record(session, new Set([1, 2]), NOW);
        yield* db.update(sessions).set({ state: "ended" });
        return [
          before.length,
          (yield* db.select().from(achievementFacts)).map(
            ({ kind, item }) => `${kind} ${item}`,
          ),
        ];
      }),
    );
    expect(kinds).toEqual([0, ["trending 1"]]);
  });
});
