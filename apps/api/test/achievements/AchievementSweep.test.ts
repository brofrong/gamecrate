import { describe, expect, it } from "bun:test";
import {
  achievementFacts,
  achievementPlayers,
  Db,
  gameDetails,
  sessionGuests,
  sessions,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import { SteamUnavailable } from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";
import * as AchievementRepo from "../../src/achievements/AchievementRepo";
import { AchievementSweep } from "../../src/achievements/AchievementSweep";
import { Achievements } from "../../src/achievements/Achievements";
import { SteamApi } from "../../src/steam/SteamApi";
import { SteamOpenData } from "../../src/steam/SteamOpenData";
import { SteamStoreApi } from "../../src/steam/SteamStoreApi";
import { seedSession, seedUser, START } from "./seed";

const steam = { owned: 0, polls: 0, down: false, broken: false };

const Steam = Layer.mergeAll(
  Layer.succeed(SteamApi, {
    getOwnedGames: () =>
      Effect.suspend(() => {
        steam.owned++;
        return steam.down
          ? Effect.fail(new SteamUnavailable({ reason: "unavailable" }))
          : Effect.succeed({
              _tag: "Games",
              games: [{ appId: 1, name: "Игра", playtimeMinutes: 0 }],
            } as const);
      }),
    getAchievementSchema: () => Effect.succeed(null),
    getPlayerAchievements: (steamId) =>
      Effect.suspend(() => {
        steam.polls++;
        return steam.broken && steamId === "bad"
          ? Effect.die("сломалось")
          : Effect.succeed({
              _tag: "Ready",
              total: 20,
              unlocked: [{ apiName: "A", unlockedAt: "2026-12-26T12:30:00Z" }],
            } as const);
      }),
  }),
  Layer.succeed(SteamOpenData, {
    rarities: () => Effect.succeed(new Map([["A", 0.5]])),
    isHorror: () => Effect.succeed(true),
  }),
  Layer.succeed(SteamStoreApi, {
    fetchDetails: () => Effect.succeed({ _tag: "NotFound" } as const),
  }),
);

const env = Layer.effect(AchievementSweep, AchievementSweep.make).pipe(
  Layer.provideMerge(Achievements.layer),
  Layer.provide(Layer.effectDiscard(AchievementRepo.startedAt(START))),
  Layer.provideMerge(Steam),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(effect: Effect.Effect<A, E, Db | AchievementSweep>) => {
  Object.assign(steam, { owned: 0, polls: 0, down: false, broken: false });
  return Effect.runPromise(effect.pipe(Effect.provide(env)));
};

const time = (text: string) => new Date(`2026-12-26T${text}Z`);

const ended = (id: string, userId: string) =>
  seedSession(
    {
      id,
      userId,
      appId: 1,
      state: "ended",
      createdAt: time("12:00:00"),
      endedAt: time("13:00:00"),
    },
    { play: ["2026-12-26T12:05:00Z", "2026-12-26T12:59:00Z"] },
  );

describe("проход", () => {
  it("догоняет тех, кто доиграл, пока api лежал", async () => {
    const result = await run(
      Effect.gen(function* () {
        const sweep = yield* AchievementSweep;
        yield* seedUser("u1", "765");
        yield* ended("s", "u1");
        yield* sweep.pass(time("20:00:00"));
        const polls = steam.polls;
        yield* sweep.pass(time("20:01:00"));
        const db = yield* Db;
        const [player] = yield* db.select().from(achievementPlayers);
        return {
          ids: [...(yield* AchievementRepo.earned("u1")).keys()],
          polls,
          pollsAfter: steam.polls,
          checkedAt: player?.checkedAt,
          details: (yield* db.select().from(gameDetails)).length,
        };
      }),
    );
    expect(result.ids).toContain("first-launch");
    expect(result.ids).toContain("got-one");
    expect(result.ids).toContain("rare-gem");
    expect(result).toMatchObject({
      polls: 1,
      pollsAfter: 1,
      checkedAt: time("20:00:00"),
      details: 1,
    });
  });

  it("после игры опрашивает Steam сразу и ещё раз через пять минут", async () => {
    const polls = await run(
      Effect.gen(function* () {
        const sweep = yield* AchievementSweep;
        yield* seedUser("u1", "765");
        yield* ended("s", "u1");
        const after: Array<number> = [];
        for (const at of [
          "13:00:30",
          "13:01:30",
          "13:04:30",
          "13:05:30",
          "13:06:30",
          "13:07:30",
          "13:08:30",
        ]) {
          yield* sweep.pass(time(at));
          after.push(steam.polls);
        }
        return after;
      }),
    );
    expect(polls).toEqual([1, 1, 1, 2, 2, 2, 2]);
  });

  it("во время игры считает гостей", async () => {
    const kinds = await run(
      Effect.gen(function* () {
        const sweep = yield* AchievementSweep;
        yield* seedUser("u1");
        yield* seedSession(
          {
            id: "s",
            userId: "u1",
            appId: 1,
            state: "playing",
            createdAt: time("12:00:00"),
          },
          { play: ["2026-12-26T12:05:00Z", "2026-12-26T12:10:00Z"] },
        );
        const db = yield* Db;
        yield* db.insert(sessionGuests).values({
          id: "g",
          sessionId: "s",
          name: "Гость",
          secretHash: "h",
          streamToken: "t",
          lastSeenAt: time("12:10:00"),
        });
        yield* sweep.pass(time("12:10:05"));
        return (yield* db.select().from(achievementFacts))
          .map(({ kind }) => kind)
          .toSorted();
      }),
    );
    // Единственная игра за неделю — она же и топ.
    expect(kinds).toEqual(["guest-minute", "trending"]);
  });

  it("на Хэллоуин отмечает хорроры, даже без привязанного Steam", async () => {
    const kinds = await run(
      Effect.gen(function* () {
        const sweep = yield* AchievementSweep;
        yield* seedUser("u1");
        yield* seedSession(
          {
            id: "s",
            userId: "u1",
            appId: 1,
            state: "playing",
            createdAt: new Date("2027-10-31T12:00:00Z"),
          },
          { play: ["2027-10-31T12:05:00Z", "2027-10-31T12:10:00Z"] },
        );
        yield* sweep.pass(new Date("2027-10-31T12:10:05Z"));
        const db = yield* Db;
        return (yield* db.select().from(achievementFacts)).map(
          ({ kind }) => kind,
        );
      }),
    );
    expect(kinds).toContain("horror");
  });

  it("ошибка на одном игроке не мешает остальным, а его проверят ещё раз", async () => {
    const [bad, good, later] = await run(
      Effect.gen(function* () {
        const sweep = yield* AchievementSweep;
        yield* seedUser("u1", "bad");
        yield* seedUser("u2", "765");
        yield* ended("s1", "u1");
        yield* ended("s2", "u2");
        steam.broken = true;
        yield* sweep.pass(time("20:00:00"));
        const first = [
          (yield* AchievementRepo.earned("u1")).size,
          (yield* AchievementRepo.earned("u2")).size,
        ];
        steam.broken = false;
        yield* sweep.pass(time("20:01:00"));
        return [...first, (yield* AchievementRepo.earned("u1")).size];
      }),
    );
    expect(bad).toBe(0);
    expect(good).toBeGreaterThan(0);
    expect(later).toBe(good);
  });
});

describe("подготовка запуска", () => {
  const starting = Effect.gen(function* () {
    yield* seedUser("u1", "765");
    yield* seedSession({
      id: "s",
      userId: "u1",
      appId: 1,
      state: "queued",
      createdAt: time("12:00:00"),
    });
  });
  const marks = Db.use((db) =>
    db
      .select()
      .from(achievementFacts)
      .where(eq(achievementFacts.kind, "untouched")),
  ).pipe(Effect.map((rows) => rows.length));

  it("смотрит библиотеку один раз на сессию", async () => {
    const result = await run(
      Effect.gen(function* () {
        const sweep = yield* AchievementSweep;
        yield* starting;
        yield* sweep.prepare(time("12:00:10"));
        yield* Db.use((db) => db.update(sessions).set({ state: "playing" }));
        yield* sweep.prepare(time("12:00:20"));
        return { owned: steam.owned, marks: yield* marks };
      }),
    );
    expect(result).toEqual({ owned: 1, marks: 1 });
  });

  it("Steam молчит — спрашивает снова раз в минуту, но не дольше пяти", async () => {
    const result = await run(
      Effect.gen(function* () {
        const sweep = yield* AchievementSweep;
        yield* starting;
        steam.down = true;
        yield* sweep.prepare(time("12:00:10"));
        yield* sweep.prepare(time("12:00:20"));
        yield* sweep.prepare(time("12:01:00"));
        yield* sweep.prepare(time("12:01:10"));
        yield* sweep.prepare(time("12:01:20"));
        yield* sweep.prepare(time("12:06:00"));
        yield* sweep.prepare(time("12:06:10"));
        return { owned: steam.owned, marks: yield* marks };
      }),
    );
    expect(result).toEqual({ owned: 2, marks: 0 });
  });
});
