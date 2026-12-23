import { describe, expect, it } from "bun:test";
import { achievementFacts, achievementPlayers, Db } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { Effect } from "effect";
import * as AchievementRepo from "../../src/achievements/AchievementRepo";
import { seedSession, seedUser, START } from "./seed";

const run = <A, E>(effect: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(effect.pipe(Effect.provide(DbTest)));

const later = (minutes: number) => new Date(START.getTime() + minutes * 60_000);

describe("AchievementRepo", () => {
  it("момент старта записывается один раз", async () => {
    const [first, second] = await run(
      Effect.gen(function* () {
        return [
          yield* AchievementRepo.startedAt(START),
          yield* AchievementRepo.startedAt(later(60)),
        ];
      }),
    );
    expect(first).toEqual(START);
    expect(second).toEqual(START);
  });

  it("выдаёт один раз и возвращает только новое", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        const fresh = yield* AchievementRepo.award(
          "u1",
          ["first-launch", "unboxing"],
          START,
        );
        const again = yield* AchievementRepo.award(
          "u1",
          ["first-launch", "h10"],
          later(1),
        );
        return { fresh, again, all: yield* AchievementRepo.earned("u1") };
      }),
    );
    expect(result.fresh.toSorted()).toEqual(["first-launch", "unboxing"]);
    expect(result.again).toEqual(["h10"]);
    expect(result.all.get("first-launch")?.earnedAt).toEqual(START);
  });

  it("распечатывает только своё и не сдвигает дату при повторе", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedUser("u2");
        yield* AchievementRepo.award("u1", ["oops", "h10"], START);
        const before = yield* AchievementRepo.unopened("u1");
        const opened = yield* AchievementRepo.open("u1", "oops", later(1));
        yield* AchievementRepo.open("u1", "oops", later(9));
        return {
          before,
          opened,
          after: yield* AchievementRepo.unopened("u1"),
          openedAt: (yield* AchievementRepo.earned("u1")).get("oops")?.openedAt,
          stranger: yield* AchievementRepo.open("u2", "oops", later(1)),
          missing: yield* AchievementRepo.open("u1", "leet", later(1)),
        };
      }),
    );
    expect(result.before).toBe(2);
    expect(result.opened).toEqual(START);
    expect(result.after).toBe(1);
    expect(result.openedAt).toEqual(later(1));
    expect(result.stranger).toBeUndefined();
    expect(result.missing).toBeUndefined();
  });

  it("пояс: неверный не запоминаем, верный обновляем", async () => {
    const zones = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        const none = yield* AchievementRepo.timeZoneOf("u1");
        yield* AchievementRepo.rememberTimeZone("u1", "Asia/Vladivostok");
        yield* AchievementRepo.rememberTimeZone("u1", "Mars/Olympus");
        const kept = yield* AchievementRepo.timeZoneOf("u1");
        yield* AchievementRepo.rememberTimeZone("u1", "Asia/Tokyo");
        return [none, kept, yield* AchievementRepo.timeZoneOf("u1")];
      }),
    );
    expect(zones).toEqual(["Europe/Moscow", "Asia/Vladivostok", "Asia/Tokyo"]);
  });

  it("повтор факта не меняет время первого", async () => {
    const rows = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        const fact = { userId: "u1", kind: "trending", item: "7" } as const;
        yield* AchievementRepo.addFacts([{ ...fact, at: START }]);
        yield* AchievementRepo.addFacts([{ ...fact, at: later(5) }]);
        yield* AchievementRepo.addFacts([]);
        const db = yield* Db;
        return yield* db.select().from(achievementFacts);
      }),
    );
    expect(rows).toEqual([
      { userId: "u1", kind: "trending", item: "7", at: START },
    ]);
  });

  it("в очередь попадают активные и те, кто доиграл, пока api лежал", async () => {
    const due = await run(
      Effect.gen(function* () {
        for (const id of ["active", "missed", "seen", "old", "just"])
          yield* seedUser(id, id === "active" ? "765" : null);
        yield* seedSession({
          id: "s-active",
          userId: "active",
          appId: 1,
          state: "queued",
          createdAt: later(110),
        });
        for (const [userId, ended] of [
          ["missed", 60],
          ["seen", 60],
          ["old", -60],
          ["just", 116],
        ] as const)
          yield* seedSession({
            id: `s-${userId}`,
            userId,
            appId: 1,
            createdAt: later(ended - 20),
            endedAt: later(ended),
          });
        const db = yield* Db;
        yield* db.insert(achievementPlayers).values([
          { userId: "missed", checkedAt: later(50) },
          { userId: "seen", checkedAt: later(70) },
          { userId: "just", checkedAt: later(117) },
        ]);
        return yield* AchievementRepo.dueSessions(START);
      }),
    );
    expect(due.map(({ userId }) => userId).toSorted()).toEqual([
      "active",
      "just",
      "missed",
    ]);
    expect(due.find(({ userId }) => userId === "active")).toMatchObject({
      sessionId: "s-active",
      steamId: "765",
      active: true,
    });
  });

  it("доля считается, когда сыграли хотя бы 20 человек", async () => {
    const [few, enough] = await run(
      Effect.gen(function* () {
        const join = (from: number, to: number) =>
          Effect.forEach(
            Array.from({ length: to - from }, (_, i) => `p${from + i}`),
            (id) =>
              Effect.gen(function* () {
                yield* seedUser(id);
                yield* seedSession(
                  { id: `s-${id}`, userId: id, appId: 1, createdAt: later(1) },
                  { play: [later(1).toISOString(), later(9).toISOString()] },
                );
              }),
            { discard: true },
          );
        yield* join(0, 19);
        yield* AchievementRepo.award("p1", ["h10"], START);
        const before = yield* AchievementRepo.shares(START);
        yield* join(19, 20);
        return [before, yield* AchievementRepo.shares(START)] as const;
      }),
    );
    expect(few).toBeNull();
    expect(enough?.get("h10")).toBe(5);
    expect(enough?.get("h50")).toBeUndefined();
  });
});
