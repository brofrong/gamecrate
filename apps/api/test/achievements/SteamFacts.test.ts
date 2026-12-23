import { describe, expect, it } from "bun:test";
import { achievementFacts, Db, gameDetails, user, userGames } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { EGS_APP_ID_MIN, OWN_APP_ID_MIN, SteamUnavailable } from "@cg/rpc";
import { and, eq } from "drizzle-orm";
import { Effect, Layer } from "effect";
import * as SteamFacts from "../../src/achievements/SteamFacts";
import {
  type OwnedGames,
  type PlayerAchievements,
  SteamApi,
} from "../../src/steam/SteamApi";
import { SteamOpenData } from "../../src/steam/SteamOpenData";
import { SteamStoreApi } from "../../src/steam/SteamStoreApi";
import { seedGames, seedSession, seedUser, START } from "./seed";

const steam = {
  owned: { _tag: "Games", games: [] } as OwnedGames | "down",
  player: { _tag: "None" } as PlayerAchievements,
  ownedCalls: 0,
  storeCalls: 0,
  rarities: null as ReadonlyMap<string, number> | null,
  rarityCalls: 0,
  horror: null as boolean | null,
  horrorCalls: 0,
};

const env = Layer.mergeAll(
  DbTest,
  Layer.succeed(SteamApi, {
    getOwnedGames: () =>
      Effect.suspend(() => {
        steam.ownedCalls++;
        return steam.owned === "down"
          ? Effect.fail(new SteamUnavailable({ reason: "unavailable" }))
          : Effect.succeed(steam.owned);
      }),
    getAchievementSchema: () => Effect.succeed(null),
    getPlayerAchievements: () => Effect.sync(() => steam.player),
  }),
  Layer.succeed(SteamStoreApi, {
    fetchDetails: () =>
      Effect.sync(() => {
        steam.storeCalls++;
        return { _tag: "NotFound" } as const;
      }),
  }),
  Layer.succeed(SteamOpenData, {
    rarities: () =>
      Effect.sync(() => {
        steam.rarityCalls++;
        return steam.rarities;
      }),
    isHorror: () =>
      Effect.sync(() => {
        steam.horrorCalls++;
        return steam.horror;
      }),
  }),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Db | SteamApi | SteamOpenData | SteamStoreApi>,
) => {
  steam.ownedCalls = 0;
  steam.storeCalls = 0;
  steam.rarityCalls = 0;
  steam.horrorCalls = 0;
  return Effect.runPromise(effect.pipe(Effect.provide(env)));
};

const CREATED = new Date("2026-12-26T12:00:00Z");
const plus = (minutes: number) =>
  new Date(CREATED.getTime() + minutes * 60_000);
const session = {
  userId: "u1",
  steamId: "765",
  sessionId: "s",
  appId: 1,
  state: "queued" as const,
  active: true,
  createdAt: CREATED,
  endedAt: null,
};

const facts = (
  kind:
    | "untouched"
    | "dormant"
    | "steam-unlock"
    | "steam-almost"
    | "steam-complete"
    | "rare-unlock"
    | "horror",
) =>
  Db.use((db) =>
    db
      .select({ item: achievementFacts.item })
      .from(achievementFacts)
      .where(
        and(eq(achievementFacts.userId, "u1"), eq(achievementFacts.kind, kind)),
      ),
  ).pipe(Effect.map((rows) => rows.map(({ item }) => item).toSorted()));

const owned = (playtimeMinutes: number, lastPlayedAt?: Date): OwnedGames => ({
  _tag: "Games",
  games: [{ appId: 1, name: "Игра", playtimeMinutes, lastPlayedAt }],
});

/** Библиотека из Steam сейчас, базовая сессия и отметки, которые из неё вышли. */
const baseline = (
  library: typeof steam.owned,
  now: Date,
  prepare: Effect.Effect<unknown, unknown, Db> = Effect.void,
) => {
  steam.owned = library;
  return run(
    Effect.gen(function* () {
      yield* seedUser("u1", "765");
      yield* seedGames(1);
      yield* seedSession({
        id: "s",
        userId: "u1",
        appId: 1,
        state: "queued",
        createdAt: CREATED,
      });
      yield* prepare;
      const done = yield* SteamFacts.baseline(session, now);
      return {
        done,
        untouched: yield* facts("untouched"),
        dormant: yield* facts("dormant"),
        calls: steam.ownedCalls,
      };
    }),
  );
};

const synced = (at: Date, playtimeMinutes: number, lastPlayed: Date | null) =>
  Db.use((db) =>
    db
      .insert(userGames)
      .values({
        userId: "u1",
        appId: 1,
        playtimeMinutes,
        steamLastPlayedAt: lastPlayed,
      })
      .pipe(
        Effect.andThen(
          db.update(user).set({ librarySyncedAt: at }).where(eq(user.id, "u1")),
        ),
      ),
  );

describe("библиотека до запуска", () => {
  it("ни минуты дома и у нас — игра нетронута", async () => {
    expect(await baseline(owned(0), plus(1))).toMatchObject({
      done: true,
      untouched: ["1"],
      dormant: [],
      calls: 1,
    });
  });

  it("играл раньше — не нетронута", async () => {
    expect((await baseline(owned(5, plus(-60)), plus(1))).untouched).toEqual(
      [],
    );
  });

  it("Steam уже посчитал эту сессию: её минуты вычитаются", async () => {
    expect((await baseline(owned(2, plus(1)), plus(3))).untouched).toEqual([
      "1",
    ]);
    expect((await baseline(owned(200, plus(1)), plus(3))).untouched).toEqual(
      [],
    );
  });

  it("играл у нас раньше — не нетронута", async () => {
    const before = seedSession(
      { id: "old", userId: "u1", appId: 1, createdAt: plus(-9000) },
      { play: [plus(-9000).toISOString(), plus(-8990).toISOString()] },
    );
    expect((await baseline(owned(0), plus(1), before)).untouched).toEqual([]);
  });

  it("полгода не открывал — старый друг; 182 дня ровно ещё нет", async () => {
    const days = (count: number) => plus(-count * 24 * 60);
    expect((await baseline(owned(300, days(183)), plus(1))).dormant).toEqual([
      "1",
    ]);
    expect((await baseline(owned(300, days(181)), plus(1))).dormant).toEqual(
      [],
    );
  });

  it("свежую библиотеку второй раз не спрашивает", async () => {
    const result = await baseline("down", plus(1), synced(plus(-10), 0, null));
    expect(result).toMatchObject({ done: true, untouched: ["1"], calls: 0 });
  });

  it("Steam перезаписал дату запуска раньше прохода — давность неизвестна", async () => {
    const result = await baseline(
      owned(300, plus(1)),
      plus(2),
      synced(plus(-9000), 300, plus(-400 * 24 * 60)),
    );
    expect(result.dormant).toEqual([]);
  });

  it("Steam молчит — повторить позже, закрытый профиль — не повторять", async () => {
    expect(await baseline("down", plus(1))).toMatchObject({
      done: false,
      untouched: [],
    });
    expect(await baseline({ _tag: "Private" }, plus(1))).toMatchObject({
      done: true,
      untouched: [],
    });
  });

  it("закрытый профиль и свежий ответ не трогают «Мои игры»", async () => {
    const libraryAfter = (library: OwnedGames) => {
      steam.owned = library;
      return run(
        Effect.gen(function* () {
          yield* seedUser("u1", "765");
          yield* seedGames(1);
          yield* synced(plus(-9000), 300, null);
          yield* SteamFacts.baseline(session, plus(1));
          const db = yield* Db;
          const [account] = yield* db
            .select({
              isPrivate: user.libraryPrivate,
              syncedAt: user.librarySyncedAt,
            })
            .from(user);
          const rows = yield* db.select().from(userGames);
          return { ...account, minutes: rows.map((r) => r.playtimeMinutes) };
        }),
      );
    };
    const untouched = {
      isPrivate: false,
      syncedAt: plus(-9000),
      minutes: [300],
    };
    expect(await libraryAfter({ _tag: "Private" })).toEqual(untouched);
    expect(await libraryAfter({ _tag: "Games", games: [] })).toEqual(untouched);
  });

  it("игра не из Steam: давность — по нашей истории", async () => {
    steam.owned = "down";
    const own = 1_900_000_001;
    const result = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedSession(
          {
            id: "old",
            userId: "u1",
            appId: own,
            createdAt: plus(-200 * 24 * 60),
          },
          {
            play: [
              plus(-200 * 24 * 60).toISOString(),
              plus(-200 * 24 * 60 + 9).toISOString(),
            ],
          },
        );
        yield* seedSession({
          id: "s",
          userId: "u1",
          appId: own,
          state: "queued",
          createdAt: CREATED,
        });
        const done = yield* SteamFacts.baseline(
          { ...session, steamId: null, appId: own },
          plus(1),
        );
        return {
          done,
          dormant: yield* facts("dormant"),
          untouched: yield* facts("untouched"),
        };
      }),
    );
    expect(result).toEqual({
      done: true,
      dormant: [String(own)],
      untouched: [],
    });
    expect(steam.ownedCalls).toBe(0);
  });
});

const list = (
  total: number,
  unlocked: ReadonlyArray<readonly [string, Date]>,
): PlayerAchievements => ({
  _tag: "Ready",
  total,
  unlocked: unlocked.map(([apiName, at]) => ({
    apiName,
    unlockedAt: at.toISOString(),
  })),
});

const unlocks = (player: PlayerAchievements, now = plus(70)) => {
  steam.player = player;
  return run(
    Effect.gen(function* () {
      yield* seedUser("u1", "765");
      yield* seedSession(
        {
          id: "s",
          userId: "u1",
          appId: 1,
          state: "playing",
          createdAt: CREATED,
        },
        { play: [plus(5).toISOString(), plus(65).toISOString()] },
      );
      yield* SteamFacts.unlocks(session, START, now);
      return {
        unlocked: yield* facts("steam-unlock"),
        almost: yield* facts("steam-almost"),
        complete: yield* facts("steam-complete"),
        rare: yield* facts("rare-unlock"),
      };
    }),
  );
};

describe("достижения Steam", () => {
  it("наши — только открытые во время игры, с запасом в две минуты", async () => {
    const result = await unlocks(
      list(20, [
        ["home", plus(-600)],
        ["early", plus(2.9)],
        ["start", plus(3)],
        ["mid", plus(30)],
        ["end", plus(67)],
        ["late", plus(67.1)],
      ]),
    );
    expect(result.unlocked).toEqual(["1:end", "1:mid", "1:start"]);
  });

  const many = (
    count: number,
    last: Date,
  ): ReadonlyArray<readonly [string, Date]> => [
    ...Array.from(
      { length: count - 1 },
      (_, i) => [`a${i}`, plus(-600 - i)] as const,
    ),
    ["last", last],
  ];

  it("90 % — от десяти достижений и хотя бы одно наше", async () => {
    expect((await unlocks(list(10, many(9, plus(30))))).almost).toEqual(["1"]);
    expect((await unlocks(list(10, many(8, plus(30))))).almost).toEqual([]);
    expect((await unlocks(list(10, many(9, plus(-600))))).almost).toEqual([]);
    expect((await unlocks(list(9, many(9, plus(30))))).almost).toEqual([]);
  });

  it("все — от пяти достижений и последнее наше", async () => {
    expect((await unlocks(list(5, many(5, plus(30))))).complete).toEqual(["1"]);
    expect((await unlocks(list(4, many(4, plus(30))))).complete).toEqual([]);
    expect((await unlocks(list(6, many(5, plus(30))))).complete).toEqual([]);
    expect(
      (await unlocks(list(5, [...many(4, plus(30)), ["after", plus(500)]])))
        .complete,
    ).toEqual([]);
  });

  it("закрытый профиль и молчание Steam не дают ничего", async () => {
    const nothing = { unlocked: [], almost: [], complete: [], rare: [] };
    expect(await unlocks({ _tag: "Private" })).toEqual(nothing);
    expect(await unlocks({ _tag: "None" })).toEqual(nothing);
  });
});

describe("редкие достижения", () => {
  const rare = (
    rarities: typeof steam.rarities,
    unlocked: ReadonlyArray<readonly [string, Date]>,
    now?: Date,
  ) => {
    steam.rarities = rarities;
    return unlocks(list(20, unlocked), now);
  };
  const rarities = new Map([
    ["gem", 0.9],
    ["edge", 1],
    ["home", 0.1],
  ]);

  it("меньше процента игроков — редкое, ровно процент — нет", async () => {
    const result = await rare(rarities, [
      ["gem", plus(30)],
      ["edge", plus(31)],
      ["unknown", plus(32)],
      ["home", plus(-600)],
    ]);
    expect(result.rare).toEqual(["1:gem"]);
    expect(steam.rarityCalls).toBe(1);
  });

  it("открытое три дня назад не считаем: тогда редкость могла быть другой", async () => {
    const result = await rare(rarities, [["gem", plus(30)]], plus(3 * 24 * 60));
    expect(result).toMatchObject({ unlocked: ["1:gem"], rare: [] });
    expect(steam.rarityCalls).toBe(0);
  });

  it("Steam молчит о редкости — само достижение записано", async () => {
    const result = await rare(null, [["gem", plus(30)]]);
    expect(result).toMatchObject({ unlocked: ["1:gem"], rare: [] });
  });
});

describe("хорроры на Хэллоуин", () => {
  const horror = (at: string, answer: boolean | null = true, appId = 1) => {
    steam.horror = answer;
    return run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* SteamFacts.horror(
          { ...session, steamId: null, appId },
          new Date(at),
        );
        return yield* facts("horror");
      }),
    );
  };

  it("спрашивает только с 30 октября по 2 ноября", async () => {
    for (const at of ["2027-10-30T00:00:00Z", "2027-11-02T23:59:00Z"])
      expect(await horror(at)).toEqual(["1"]);
    for (const at of [
      "2027-10-29T23:59:00Z",
      "2027-11-03T00:00:00Z",
      "2027-12-31T12:00:00Z",
    ]) {
      expect(await horror(at)).toEqual([]);
      expect(steam.horrorCalls).toBe(0);
    }
  });

  it("не хоррор и молчание — без отметки; игры не из Steam не спрашивает", async () => {
    expect(await horror("2027-10-31T12:00:00Z", false)).toEqual([]);
    expect(await horror("2027-10-31T12:00:00Z", null)).toEqual([]);
    for (const appId of [OWN_APP_ID_MIN, EGS_APP_ID_MIN]) {
      expect(await horror("2027-10-31T12:00:00Z", true, appId)).toEqual([]);
      expect(steam.horrorCalls).toBe(0);
    }
  });
});

describe("когда спрашивать Steam", () => {
  const playing = { ...session, state: "playing" as const };
  const ended = {
    ...session,
    active: false,
    state: "ended" as const,
    endedAt: plus(60),
  };

  it("во время игры — раз в десять минут", () => {
    expect(SteamFacts.unlocksDue(playing, undefined, plus(1))).toBe(true);
    expect(SteamFacts.unlocksDue(playing, plus(1), plus(10.9))).toBe(false);
    expect(SteamFacts.unlocksDue(playing, plus(1), plus(11))).toBe(true);
    expect(SteamFacts.unlocksDue(session, undefined, plus(1))).toBe(false);
  });

  it("после игры — сразу и ещё раз через пять минут", () => {
    expect(SteamFacts.unlocksDue(ended, plus(59), plus(60.5))).toBe(true);
    expect(SteamFacts.unlocksDue(ended, plus(60.5), plus(64))).toBe(false);
    expect(SteamFacts.unlocksDue(ended, plus(60.5), plus(65))).toBe(true);
    expect(SteamFacts.unlocksDue(ended, plus(65), plus(66))).toBe(false);
  });
});

describe("карточка игры", () => {
  it("спрашивает Steam Store, только если кэша нет", async () => {
    await run(
      Effect.gen(function* () {
        yield* seedGames(1);
        yield* SteamFacts.details(1, CREATED);
        yield* SteamFacts.details(1, plus(1));
        const db = yield* Db;
        expect(yield* db.select().from(gameDetails)).toHaveLength(1);
      }),
    );
    expect(steam.storeCalls).toBe(1);
  });
});
