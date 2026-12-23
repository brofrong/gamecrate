import { describe, expect, it } from "bun:test";
import { Db, games, playSegments, sessions, user, userGames } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { Effect } from "effect";
import { monthAchievements } from "../../src/time/MonthAchievements";
import { monthSummary } from "../../src/time/TimeRepo";
import {
  type AchievementSchemaEntry,
  type PlayerAchievements,
  SteamApi,
} from "../../src/steam/SteamApi";

const userId = "u-diary";
const now = new Date("2026-12-10T12:00:00Z");
const december = { month: "2026-12", utcOffsetMinutes: 180 };

const run = <A>(effect: Effect.Effect<A, never, Db>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Db;
      yield* db
        .insert(user)
        .values({ id: userId, name: "Игрок", email: "diary@example.test" });
      yield* db.insert(games).values([
        { appId: 1, name: "Terraria" },
        { appId: 2, name: "Hades" },
      ]);
      return yield* effect;
    }).pipe(Effect.orDie, Effect.provide(DbTest)),
  );

/** Одна сессия с отрезками игры `[начало, конец]`. */
const played = (
  id: string,
  appId: number,
  segments: ReadonlyArray<readonly [string, string]>,
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(sessions).values({
      id,
      userId,
      appId,
      state: "ended",
      createdAt: new Date(Date.parse(segments[0]?.[0] ?? "") - 20 * 60_000),
    });
    yield* db.insert(playSegments).values(
      segments.map(([startedAt, endedAt]) => ({
        sessionId: id,
        userId,
        appId,
        startedAt: new Date(startedAt),
        endedAt: new Date(endedAt),
        billable: true,
        open: false,
      })),
    );
  }).pipe(Effect.orDie);

describe("monthSummary", () => {
  it("границы сессии — от первого отрезка до последнего, без очереди и загрузки", async () => {
    const summary = await run(
      Effect.gen(function* () {
        yield* played("s", 1, [
          ["2026-12-05T18:30:00Z", "2026-12-05T18:50:00Z"],
          ["2026-12-05T18:00:00Z", "2026-12-05T18:10:00Z"],
        ]);
        return yield* monthSummary(userId, december, now);
      }),
    );
    expect(summary.sessions).toEqual([
      {
        sessionId: "s",
        appId: 1,
        name: "Terraria",
        startedAt: "2026-12-05T18:00:00.000Z",
        endedAt: "2026-12-05T18:50:00.000Z",
        minutes: 30,
      },
    ]);
  });

  it("текущий месяц сравнивает с прошлым до этого же дня и часа", async () => {
    const summary = await run(
      Effect.gen(function* () {
        yield* played("before", 1, [
          ["2026-11-10T11:00:00Z", "2026-11-10T11:40:00Z"],
        ]);
        yield* played("after", 1, [
          ["2026-11-10T13:00:00Z", "2026-11-10T15:00:00Z"],
        ]);
        return yield* monthSummary(userId, december, now);
      }),
    );
    expect(summary.previousMinutes).toBe(40);
  });

  it("31-го числа прошлый месяц из 30 дней не залезает в текущий", async () => {
    const summary = await run(
      Effect.gen(function* () {
        yield* played("nov", 1, [
          ["2026-11-30T10:00:00Z", "2026-11-30T10:30:00Z"],
        ]);
        yield* played("dec", 1, [
          ["2026-12-01T00:00:00Z", "2026-12-01T01:00:00Z"],
        ]);
        return yield* monthSummary(
          userId,
          december,
          new Date("2026-12-31T20:00:00Z"),
        );
      }),
    );
    expect([summary.previousMinutes, summary.totalMinutes]).toEqual([30, 60]);
  });

  it("playable — только игры, которые ещё в библиотеке", async () => {
    const summary = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(userGames).values({ userId, appId: 2 });
        yield* played("a", 1, [
          ["2026-12-02T10:00:00Z", "2026-12-02T11:00:00Z"],
        ]);
        yield* played("b", 2, [
          ["2026-12-03T10:00:00Z", "2026-12-03T10:30:00Z"],
        ]);
        return yield* monthSummary(userId, december, now);
      }).pipe(Effect.orDie),
    );
    expect(summary.byGame.map((g) => [g.appId, g.playable])).toEqual([
      [1, false],
      [2, true],
    ]);
  });
});

describe("monthAchievements", () => {
  const schemaRow = (apiName: string): AchievementSchemaEntry => ({
    apiName,
    name: `Имя ${apiName}`,
    description: "",
    icon: `https://icons.test/${apiName}.jpg`,
    iconGray: "",
    hidden: false,
  });

  const withSteam = (
    players: Readonly<Record<number, PlayerAchievements>>,
    asked: number[] = [],
  ) =>
    Effect.provideService(SteamApi, {
      getOwnedGames: () => Effect.die("не нужен"),
      getAchievementSchema: () =>
        Effect.succeed(["old", "first", "second"].map(schemaRow)),
      getPlayerAchievements: (_steamId, appId) =>
        Effect.sync(() => {
          asked.push(appId);
          return players[appId] ?? { _tag: "None" };
        }),
    });

  const played2 = Effect.all([
    played("a", 1, [["2026-12-02T10:00:00Z", "2026-12-02T11:00:00Z"]]),
    played("b", 2, [["2026-12-03T10:00:00Z", "2026-12-03T10:00:40Z"]]),
  ]);

  it("берёт открытое в этом месяце, новые — первыми, и только в сыгранных играх", async () => {
    const asked: number[] = [];
    const result = await run(
      played2.pipe(
        Effect.andThen(monthAchievements(userId, "7656", december, now)),
        withSteam(
          {
            1: {
              _tag: "Ready",
              total: 4,
              unlocked: [
                { apiName: "old", unlockedAt: "2026-11-20T10:00:00.000Z" },
                { apiName: "first", unlockedAt: "2026-12-02T10:10:00.000Z" },
                { apiName: "second", unlockedAt: "2026-12-02T10:40:00.000Z" },
                { apiName: "нет в схеме", unlockedAt: "2026-12-02T10:50:00Z" },
              ],
            },
          },
          asked,
        ),
      ),
    );
    expect(
      result._tag === "Ready" &&
        result.unlocked.map((a) => [a.gameName, a.name]),
    ).toEqual([
      ["Terraria", "Имя second"],
      ["Terraria", "Имя first"],
    ]);
    // Во вторую игру играли меньше минуты — запрос в Steam на неё не тратится.
    expect(asked).toEqual([1]);
  });

  it("закрытый профиль — Private", async () => {
    const result = await run(
      played2.pipe(
        Effect.andThen(monthAchievements(userId, "7656", december, now)),
        withSteam({ 1: { _tag: "Private" } }),
      ),
    );
    expect(result).toEqual({ _tag: "Private" });
  });

  it("без Steam — Unlinked, в Steam не ходит", async () => {
    const asked: number[] = [];
    const result = await run(
      monthAchievements(userId, null, december, now).pipe(withSteam({}, asked)),
    );
    expect(result).toEqual({ _tag: "Unlinked" });
    expect(asked).toEqual([]);
  });
});
