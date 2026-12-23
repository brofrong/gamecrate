// `library.trending`: топ GameCrate — разные игроки за 7 суток с добором за 30, движение — против
// предыдущих 7 суток; списки Steam дополняются библиотекой, облаком и риском.
import { describe, expect, it } from "bun:test";
import { antiCheatGames, Db, games, sessions, user, userGames } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { type CurrentUserShape, LibraryRpcs } from "@cg/rpc";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { emptyCharts } from "../../src/library/SteamCharts";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { LibraryRpcHandlers } from "../../src/library/rpc";
import { ProtonDb } from "../../src/steam/ProtonDb";
import { SteamApi } from "../../src/steam/SteamApi";
import { SteamStoreApi } from "../../src/steam/SteamStoreApi";
import { steamChartsOf } from "./steamCharts";

const trendingUser: CurrentUserShape = {
  id: "u-trending",
  name: "Игрок",
  image: null,
  role: "player",
  steamId: null,
  email: null,
  emailVerified: false,
};

const fakeAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.succeed(Option.some(trendingUser)),
});

// `getOwnedGames`/`fetchTier` не вызываются: у `trendingUser` нет `steamId`. Заглушки
// нужны только чтобы удовлетворить тип окружения хендлера `library.list`.
const steamLayer = Layer.succeed(
  SteamApi,
  SteamApi.of({
    getOwnedGames: () => Effect.die("not used in trending tests"),
    getAchievementSchema: () => Effect.die("not used in trending tests"),
    getPlayerAchievements: () => Effect.die("not used in trending tests"),
  }),
);
const protonLayer = Layer.succeed(
  ProtonDb,
  ProtonDb.of({ fetchTier: () => Effect.die("not used in trending tests") }),
);

const storeLayer = Layer.succeed(
  SteamStoreApi,
  SteamStoreApi.of({
    fetchDetails: () => Effect.die("not used in trending tests"),
  }),
);

/** Списки Steam меняются от теста к тесту. */
const steam = { state: emptyCharts };
const chartsLayer = Layer.unwrap(Effect.sync(() => steamChartsOf(steam.state)));

const env = Layer.mergeAll(LibraryRpcHandlers, RpcMiddlewares).pipe(
  Layer.provide(fakeAuth),
  Layer.provideMerge(
    Layer.mergeAll(steamLayer, protonLayer, storeLayer, chartsLayer),
  ),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
) => Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));

const insertUser = (db: Db["Service"], id: string) =>
  db.insert(user).values({ id, name: "Игрок", email: `${id}@example.test` });

const insertGames = (db: Db["Service"], appIds: ReadonlyArray<number>) =>
  db
    .insert(games)
    .values(appIds.map((appId) => ({ appId, name: `Game ${appId}` })));

const client = RpcTest.makeClient(LibraryRpcs);

const day = 24 * 60 * 60_000;

/** Завершённая сессия `daysAgo` суток назад; пользователя заводит сама. */
const played = (
  db: Db["Service"],
  userId: string,
  appId: number,
  daysAgo: number,
  state: "ended" | "failed" = "ended",
) =>
  Effect.gen(function* () {
    yield* insertUser(db, userId).pipe(Effect.ignore);
    const createdAt = new Date(Date.now() - daysAgo * day);
    yield* db.insert(sessions).values({
      id: `s-${userId}-${appId}-${daysAgo}-${state}`,
      userId,
      appId,
      state,
      createdAt,
      endedAt: new Date(createdAt.getTime() + 5 * 60_000),
    });
  });

const live = (db: Db["Service"], userId: string, appId: number) =>
  Effect.gen(function* () {
    yield* insertUser(db, userId);
    yield* db.insert(sessions).values({
      id: `s-live-${userId}`,
      userId,
      appId,
      state: "playing",
      createdAt: new Date(),
    });
  });

const trending = (seed: (db: Db["Service"]) => Effect.Effect<void, unknown>) =>
  run(
    Effect.gen(function* () {
      const db = yield* Db;
      yield* insertUser(db, trendingUser.id);
      yield* seed(db);
      return yield* (yield* client)["library.trending"]();
    }),
  );

describe("library.trending: топ GameCrate", () => {
  it("считает разных игроков за неделю, живые сессии — отдельно, failed — никак", async () => {
    const view = await trending((db) =>
      Effect.gen(function* () {
        yield* insertGames(db, [100, 101, 102]);
        yield* live(db, "u-1", 100);
        yield* live(db, "u-2", 100);
        yield* played(db, "u-1", 100, 2);
        for (const daysAgo of [1, 2, 3]) yield* played(db, "u-3", 101, daysAgo);
        yield* played(db, "u-3", 102, 1, "failed");
      }),
    );
    expect(view.crate.map((e) => ({ appId: e.appId, stat: e.stat }))).toEqual([
      {
        appId: 100,
        stat: { _tag: "Crate", playing: 2, players: 2, period: "week" },
      },
      {
        appId: 101,
        stat: { _tag: "Crate", playing: 0, players: 1, period: "week" },
      },
    ]);
    expect(view.topSellers).toEqual([]);
  });

  it("добирает играми за месяц и ставит их после недельных", async () => {
    const view = await trending((db) =>
      Effect.gen(function* () {
        yield* insertGames(db, [100, 101, 102]);
        yield* played(db, "u-1", 100, 1);
        yield* played(db, "u-1", 101, 20);
        yield* played(db, "u-2", 101, 21);
        yield* played(db, "u-2", 102, 31);
      }),
    );
    expect(view.crate.map((e) => [e.appId, e.stat])).toEqual([
      [100, { _tag: "Crate", playing: 0, players: 1, period: "week" }],
      [101, { _tag: "Crate", playing: 0, players: 2, period: "month" }],
    ]);
  });

  it("движение — против прошлой недели, новичок — null, без прошлой недели поля нет", async () => {
    const view = await trending((db) =>
      Effect.gen(function* () {
        yield* insertGames(db, [100, 101, 102]);
        for (const id of ["u-1", "u-2"]) yield* played(db, id, 100, 9);
        yield* played(db, "u-1", 101, 9);
        for (const id of ["u-1", "u-2", "u-3"]) yield* played(db, id, 101, 1);
        for (const id of ["u-1", "u-2"]) yield* played(db, id, 102, 1);
        yield* played(db, "u-1", 100, 1);
      }),
    );
    expect(view.crate.map((e) => [e.appId, e.movement])).toEqual([
      [101, 1],
      [102, null],
      [100, -2],
    ]);

    const first = await trending((db) =>
      Effect.gen(function* () {
        yield* insertGames(db, [100]);
        yield* played(db, "u-1", 100, 1);
      }),
    );
    expect(first.crate[0]?.movement).toBeUndefined();
  });

  it("не больше десяти игр; inLibrary — по библиотеке самого игрока", async () => {
    const appIds = Array.from({ length: 13 }, (_, i) => 300 + i);
    const view = await trending((db) =>
      Effect.gen(function* () {
        yield* insertGames(db, appIds);
        yield* db
          .insert(userGames)
          .values({ userId: trendingUser.id, appId: 300, playtimeMinutes: 0 });
        for (const appId of appIds) yield* live(db, `u-${appId}`, appId);
      }),
    );
    expect(view.crate.length).toBe(10);
    expect(view.crate.filter((e) => e.inLibrary).map((e) => e.appId)).toEqual([
      300,
    ]);
  });
});

describe("library.trending: списки Steam", () => {
  const store = {
    capsuleUrl: "https://steam/capsule.jpg",
    headerUrl: "https://steam/header.jpg",
    heroUrl: null,
    shortDescription: "Описание",
    price: {
      _tag: "Paid",
      text: "900 ₽",
      fullText: "1200 ₽",
      discountPercent: 25,
    },
    reviewPercent: 81,
    clip: null,
  } as const;
  const item = (name: string) => ({
    name,
    releasedAt: null,
    listable: true,
    store,
  });

  it("цена, библиотека и риск античита приходят в карточке", async () => {
    steam.state = {
      charts: {
        ...emptyCharts.charts,
        mostPlayed: [
          {
            appId: 500,
            name: "Blocked",
            stat: { _tag: "Peak", online: 1000 },
            movement: 3,
          },
          { appId: 501, name: "Owned", stat: null, movement: null },
        ],
      },
      items: new Map([
        [500, item("Blocked")],
        [501, item("Owned")],
      ]),
    };
    try {
      const view = await trending((db) =>
        Effect.gen(function* () {
          yield* insertGames(db, [500, 501]);
          yield* db.insert(userGames).values({
            userId: trendingUser.id,
            appId: 501,
            playtimeMinutes: 0,
          });
          yield* db.insert(antiCheatGames).values({
            store: "steam",
            storeId: "500",
            antiCheats: ["BattlEye"],
          });
        }),
      );
      expect(view.mostPlayed).toMatchObject([
        {
          appId: 500,
          movement: 3,
          inLibrary: false,
          store,
          stat: { _tag: "Peak", online: 1000 },
          risk: { _tag: "AntiCheat", names: ["BattlEye"] },
        },
        { appId: 501, movement: null, inLibrary: true },
      ]);
      expect(view.mostPlayed[1]?.risk).toBeUndefined();
    } finally {
      steam.state = emptyCharts;
    }
  });
});
