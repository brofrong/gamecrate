// Свои игры (сборки вне Steam, карточка в `own_games`) работают без Steam: библиотека при
// закрытом профиле, запуск, страница игры без Steam Store.
import { describe, expect, it } from "bun:test";
import {
  Db,
  games,
  ownGames,
  playSegments,
  sessions,
  user,
  userGames,
  workerClasses,
  workers,
} from "@cg/db";
import { DbTest, seedOwnGame } from "@cg/db/test";
import { type CurrentUserShape, LibraryRpcs, SessionRpcs } from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { LibraryRpcHandlers } from "../../src/library/rpc";
import { SessionEvents } from "../../src/session/SessionEvents";
import { SessionRpcHandlers } from "../../src/session/rpc";
import { SessionWindows } from "../../src/session/SessionWindows";
import { ProtonDb } from "../../src/steam/ProtonDb";
import { SteamApi } from "../../src/steam/SteamApi";
import { SteamStoreApi } from "../../src/steam/SteamStoreApi";
import { noSteamCharts } from "./steamCharts";

const SOH = 1900000001;
const soh = {
  slug: "soh",
  name: "Ship of Harkinian",
  version: "9.3.1-1",
  card: {
    description: "Фанатский ПК-порт Ocarina of Time.",
    controls: [{ action: "Прыжок", keyboard: "Пробел", gamepad: "A" }],
    source: {
      label: "Shipwright",
      url: "https://github.com/HarbourMasters/Shipwright",
    },
    cover: "c0c0c0c0c0c0c0c0.jpg",
    screenshots: ["0123456789abcdef.jpg", "fedcba9876543210.jpg"],
  },
};

const noSteam: CurrentUserShape = {
  id: "u-own",
  name: "Игрок",
  image: null,
  role: "player",
  steamId: null,
  email: null,
  emailVerified: false,
};
const withSteam: CurrentUserShape = {
  ...noSteam,
  id: "u-own-steam",
  steamId: "76561197960287930",
};
const admin: CurrentUserShape = {
  ...noSteam,
  id: "u-own-admin",
  name: "Админ",
  role: "admin",
};

const state = { current: noSteam };

const fakeAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.sync(() => Option.some(state.current)),
});

// Ни Steam Web API, ни Steam Store, ни ProtonDB своим играм не нужны: любой
// вызов роняет тест.
const steamLayer = Layer.succeed(
  SteamApi,
  SteamApi.of({
    getOwnedGames: () => Effect.die("Steam Web API called for own games"),
    getAchievementSchema: () => Effect.die("Steam achievements called"),
    getPlayerAchievements: () => Effect.die("Steam achievements called"),
  }),
);
const emptyTrending = {
  crate: [],
  topSellers: [],
  mostPlayed: [],
  newReleases: [],
};

const storeLayer = Layer.succeed(
  SteamStoreApi,
  SteamStoreApi.of({
    fetchDetails: () => Effect.die("Steam Store called for an own game"),
  }),
);
const protonLayer = Layer.succeed(
  ProtonDb,
  ProtonDb.of({ fetchTier: () => Effect.die("ProtonDB called") }),
);

const env = Layer.mergeAll(
  LibraryRpcHandlers,
  SessionRpcHandlers,
  RpcMiddlewares,
).pipe(
  Layer.provide(fakeAuth),
  Layer.provide(SessionEvents.layer),
  Layer.provide(
    Layer.succeed(SessionWindows, {
      ask: () => Effect.die("SessionWindows called"),
    }),
  ),
  Layer.provideMerge(
    Layer.mergeAll(steamLayer, storeLayer, protonLayer, noSteamCharts),
  ),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
  current: CurrentUserShape = noSteam,
) => {
  state.current = current;
  return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));
};

const library = RpcTest.makeClient(LibraryRpcs);
const session = RpcTest.makeClient(SessionRpcs);

const GiB = 1024 ** 3;

/** Пользователи и SoH с карточкой; `published` — открыта ли она игрокам. */
const seed = (opts: { readonly published: boolean }) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(user).values(
      [noSteam, withSteam, admin].map((u) => ({
        id: u.id,
        name: u.name,
        email: `${u.id}@example.test`,
        steamId: u.steamId,
        role: u.role,
      })),
    );
    yield* seedOwnGame({ appId: SOH, ...soh, published: opts.published });
  });

/** Воркер на связи, с классом, железом под требования SoH и её активным пакетом. */
const seedWorker = Effect.gen(function* () {
  const db = yield* Db;
  const [cls] = yield* db.select().from(workerClasses);
  yield* db.insert(workers).values({
    id: "w1",
    publicIp: "203.0.113.1",
    slots: 1,
    roles: ["worker"],
    classId: cls!.id,
    lastSeenAt: new Date(),
    hardware: {
      cpuModel: "Test CPU",
      cpuCores: 8,
      cpuThreads: 16,
      memoryBytes: 32 * GiB,
      gpus: [{ name: "Test GPU", memoryBytes: 8 * GiB }],
      disks: [],
    },
    stats: {
      cpuPercent: 0,
      memory: { totalBytes: 0, usedBytes: 0, cacheBytes: 0 },
      gpus: [],
      filesystems: [],
      uptimeSeconds: 0,
      ownGames: [{ slug: soh.slug, version: soh.version }],
    },
  });
});

const sohEntry = {
  appId: SOH,
  name: soh.name,
  playtimeMinutes: 0,
  protonTier: "pending",
  coverUrl: "/own-games/1900000001/cover.jpg",
  cloud: { _tag: "Ready" },
  lastPlayedAt: null,
} as const;

describe("own games", () => {
  it("user without Steam sees published own games in library", async () => {
    const view = await run(
      Effect.gen(function* () {
        yield* seed({ published: true });
        return yield* (yield* library)["library.list"]();
      }),
    );
    expect(view._tag).toBe("Ready");
    if (view._tag !== "Ready") return;
    expect(view.entries).toEqual([sohEntry]);
    expect(view.syncedAt).toBeNull();
    expect(view.steamProfile).toBe(false);
  });

  it("private Steam profile still lists own games", async () => {
    const view = await run(
      Effect.gen(function* () {
        yield* seed({ published: true });
        const db = yield* Db;
        // Steam уже синхронизировался и сказал «профиль скрыт»: старые
        // Steam-игры не показываются, свои — да.
        yield* db.insert(games).values({ appId: 10, name: "Hades" });
        yield* db
          .insert(userGames)
          .values({ userId: withSteam.id, appId: 10, playtimeMinutes: 5 });
        yield* db
          .update(user)
          .set({ libraryPrivate: true, librarySyncedAt: new Date() })
          .where(eq(user.id, withSteam.id));
        return yield* (yield* library)["library.list"]();
      }),
      withSteam,
    );
    expect(view._tag).toBe("Private");
    expect(view.entries).toContainEqual(sohEntry);
    expect(view.entries.map((entry) => entry.appId)).not.toContain(10);
  });

  it("own playtime comes from closed play segments", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed({ published: true });
        const db = yield* Db;
        const mine = crypto.randomUUID();
        const theirs = crypto.randomUUID();
        const t0 = Date.parse("2026-11-01T10:00:00.000Z");
        const at = (minutes: number) => new Date(t0 + minutes * 60_000);
        yield* db.insert(sessions).values([
          {
            id: mine,
            userId: noSteam.id,
            appId: SOH,
            state: "ended",
            createdAt: at(0),
            endedAt: at(60),
          },
          {
            id: theirs,
            userId: withSteam.id,
            appId: SOH,
            state: "ended",
            createdAt: at(0),
            endedAt: at(60),
          },
        ]);
        yield* db.insert(playSegments).values([
          // 30 мин + 15,5 мин закрытых → 45 (вниз от 45,5).
          {
            sessionId: mine,
            userId: noSteam.id,
            appId: SOH,
            startedAt: at(0),
            endedAt: at(30),
            billable: true,
            open: false,
          },
          {
            sessionId: mine,
            userId: noSteam.id,
            appId: SOH,
            startedAt: at(40),
            endedAt: at(55.5),
            billable: false,
            open: false,
          },
          // Открытый отрезок и чужая сессия — не в счёт.
          {
            sessionId: mine,
            userId: noSteam.id,
            appId: SOH,
            startedAt: at(56),
            endedAt: at(59),
            billable: true,
            open: true,
          },
          {
            sessionId: theirs,
            userId: withSteam.id,
            appId: SOH,
            startedAt: at(0),
            endedAt: at(50),
            billable: true,
            open: false,
          },
        ]);
        const rpc = yield* library;
        const list = yield* rpc["library.list"]();
        const page = yield* rpc["library.game"]({ appId: SOH });
        return { list, page };
      }),
    );
    const entry = result.list.entries.find((e) => e.appId === SOH);
    expect(entry?.playtimeMinutes).toBe(45);
    expect(entry?.lastPlayedAt).toBe("2026-11-01T10:00:00.000Z");
    expect(result.page.playtimeMinutes).toBe(45);
    expect(result.page.sessions).toHaveLength(1);
  });

  it("user without Steam can start a published own game", async () => {
    const view = await run(
      Effect.gen(function* () {
        yield* seed({ published: true });
        yield* seedWorker;
        return yield* (yield* session)["session.start"]({ appId: SOH });
      }),
    );
    expect(view).toMatchObject({
      appId: SOH,
      gameName: soh.name,
      state: "queued",
    });
  });

  it("unpublished own game is not found and not startable", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed({ published: false });
        yield* seedWorker;
        const rpc = yield* library;
        const list = yield* rpc["library.list"]();
        const page = yield* Effect.flip(rpc["library.game"]({ appId: SOH }));
        const start = yield* Effect.flip(
          (yield* session)["session.start"]({ appId: SOH }),
        );
        const db = yield* Db;
        const rows = yield* db.select().from(sessions);
        return { list, page, start, rows };
      }),
    );
    expect(result.list.entries).toEqual([]);
    expect(result.page).toMatchObject({ _tag: "GameNotFound", appId: SOH });
    expect(result.start).toMatchObject({ _tag: "GameNotOwned", appId: SOH });
    expect(result.rows).toHaveLength(0);
  });

  it("hidden own game leaves recent and trending, open one is in library", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed({ published: true });
        const db = yield* Db;
        // Своя сессия — недавно сыграна; чужая идёт сейчас.
        yield* db.insert(sessions).values([
          {
            id: crypto.randomUUID(),
            userId: noSteam.id,
            appId: SOH,
            state: "ended",
            endedAt: new Date(),
          },
          {
            id: crypto.randomUUID(),
            userId: withSteam.id,
            appId: SOH,
            state: "playing",
          },
        ]);
        const rpc = yield* library;
        const open = {
          recent: yield* rpc["library.recent"](),
          trending: yield* rpc["library.trending"](),
        };
        yield* db
          .update(ownGames)
          .set({ published: false })
          .where(eq(ownGames.appId, SOH));
        const hidden = {
          recent: yield* rpc["library.recent"](),
          trending: yield* rpc["library.trending"](),
        };
        return { open, hidden };
      }),
    );
    expect(result.open.recent.map((entry) => entry.appId)).toEqual([SOH]);
    expect(result.open.trending.crate).toMatchObject([
      {
        appId: SOH,
        inLibrary: true,
        cloud: { _tag: "Ready" },
        store: null,
        stat: { players: 2 },
      },
    ]);
    expect(result.hidden).toEqual({
      recent: [],
      trending: emptyTrending,
    });
  });

  it("own game page has own info and never calls Steam Store", async () => {
    const view = await run(
      Effect.gen(function* () {
        yield* seed({ published: true });
        yield* seedWorker;
        return yield* (yield* library)["library.game"]({ appId: SOH });
      }),
      withSteam,
    );
    expect(view).toEqual({
      appId: SOH,
      name: soh.name,
      coverUrl: "/own-games/1900000001/cover.jpg",
      cloud: { _tag: "Ready" },
      protonTier: "pending",
      inLibrary: true,
      playtimeMinutes: 0,
      sizeBytes: null,
      lastSession: null,
      sessions: [],
      details: null,
      achievements: { _tag: "None" },
      available: true,
      own: {
        description: soh.card.description,
        controls: soh.card.controls,
        source: soh.card.source,
        screenshots: [
          "/own-games/1900000001/0123456789abcdef.jpg",
          "/own-games/1900000001/fedcba9876543210.jpg",
        ],
        published: true,
      },
    });
  });

  it("own game without a source link has source null", async () => {
    const view = await run(
      Effect.gen(function* () {
        yield* seed({ published: false });
        const db = yield* Db;
        yield* seedOwnGame({
          slug: "kub",
          name: "Сборка куба",
          published: true,
          card: { description: "Своя сборка." },
        });
        const [row] = yield* db
          .select({ appId: ownGames.appId })
          .from(ownGames)
          .where(eq(ownGames.slug, "kub"));
        return yield* (yield* library)["library.game"]({ appId: row!.appId });
      }),
    );
    expect(view.name).toBe("Сборка куба");
    expect(view.own).toEqual({
      description: "Своя сборка.",
      controls: [],
      source: null,
      screenshots: [],
      published: true,
    });
  });

  it("game being deleted is hidden from players even if still published", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed({ published: true });
        const db = yield* Db;
        yield* db
          .update(ownGames)
          .set({ deletingAt: new Date() })
          .where(eq(ownGames.appId, SOH));
        const rpc = yield* library;
        const list = yield* rpc["library.list"]();
        const page = yield* Effect.flip(rpc["library.game"]({ appId: SOH }));
        return { list, page };
      }),
    );
    expect(result.list.entries).toEqual([]);
    expect(result.page).toMatchObject({ _tag: "GameNotFound", appId: SOH });
  });
});

describe("own games: admin and unpublished games", () => {
  it("admin starts an unpublished own game, player gets NotOwned", async () => {
    const player = await run(
      Effect.gen(function* () {
        yield* seed({ published: false });
        yield* seedWorker;
        return yield* Effect.flip(
          (yield* session)["session.start"]({ appId: SOH }),
        );
      }),
    );
    expect(player).toMatchObject({ _tag: "GameNotOwned", appId: SOH });

    const byAdmin = await run(
      Effect.gen(function* () {
        yield* seed({ published: false });
        yield* seedWorker;
        const view = yield* (yield* session)["session.start"]({ appId: SOH });
        const db = yield* Db;
        const rows = yield* db
          .select({ userId: sessions.userId, appId: sessions.appId })
          .from(sessions);
        return { view, rows };
      }),
      admin,
    );
    expect(byAdmin.view).toMatchObject({ appId: SOH, state: "queued" });
    expect(byAdmin.rows).toEqual([{ userId: admin.id, appId: SOH }]);
  });

  it("admin gets the page of an unpublished game with published false", async () => {
    const view = await run(
      Effect.gen(function* () {
        yield* seed({ published: false });
        yield* seedWorker;
        return yield* (yield* library)["library.game"]({ appId: SOH });
      }),
      admin,
    );
    expect(view).toMatchObject({
      appId: SOH,
      name: soh.name,
      available: true,
      own: { published: false },
    });
  });

  it("admin library lists an unpublished game as hidden, recent and trending stay player-only", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed({ published: false });
        const db = yield* Db;
        yield* db.insert(sessions).values({
          id: crypto.randomUUID(),
          userId: admin.id,
          appId: SOH,
          state: "ended",
          endedAt: new Date(),
        });
        const rpc = yield* library;
        return {
          list: yield* rpc["library.list"](),
          recent: yield* rpc["library.recent"](),
          trending: yield* rpc["library.trending"](),
        };
      }),
      admin,
    );
    expect(result.list.entries).toEqual([
      expect.objectContaining({ appId: SOH, hidden: true }),
    ]);
    expect(result.recent).toEqual([]);
    expect(result.trending).toEqual(emptyTrending);
  });

  it("published game has no hidden mark in admin library", async () => {
    const view = await run(
      Effect.gen(function* () {
        yield* seed({ published: true });
        return yield* (yield* library)["library.list"]();
      }),
      admin,
    );
    expect(view.entries).toEqual([sohEntry]);
  });

  it("game being deleted is neither shown nor started, even for admin", async () => {
    const forAdmin = await run(
      Effect.gen(function* () {
        yield* seed({ published: false });
        yield* seedWorker;
        const db = yield* Db;
        yield* db
          .update(ownGames)
          .set({ deletingAt: new Date() })
          .where(eq(ownGames.appId, SOH));
        const rpc = yield* library;
        const list = yield* rpc["library.list"]();
        const page = yield* Effect.flip(rpc["library.game"]({ appId: SOH }));
        const start = yield* Effect.flip(
          (yield* session)["session.start"]({ appId: SOH }),
        );
        return { list, page, start };
      }),
      admin,
    );
    expect(forAdmin.list.entries).toEqual([]);
    expect(forAdmin.page).toMatchObject({ _tag: "GameNotFound", appId: SOH });
    expect(forAdmin.start).toMatchObject({ _tag: "GameNotOwned", appId: SOH });

    const forPlayer = await run(
      Effect.gen(function* () {
        yield* seed({ published: true });
        yield* seedWorker;
        const db = yield* Db;
        yield* db
          .update(ownGames)
          .set({ deletingAt: new Date() })
          .where(eq(ownGames.appId, SOH));
        return yield* Effect.flip(
          (yield* session)["session.start"]({ appId: SOH }),
        );
      }),
    );
    expect(forPlayer).toMatchObject({ _tag: "GameNotOwned", appId: SOH });
  });

  it("game without a ready version is neither shown nor started for admin", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed({ published: false });
        yield* seedWorker;
        const db = yield* Db;
        yield* db
          .update(ownGames)
          .set({ version: null })
          .where(eq(ownGames.appId, SOH));
        const rpc = yield* library;
        const list = yield* rpc["library.list"]();
        const page = yield* Effect.flip(rpc["library.game"]({ appId: SOH }));
        const start = yield* Effect.flip(
          (yield* session)["session.start"]({ appId: SOH }),
        );
        return { list, page, start };
      }),
      admin,
    );
    expect(result.list.entries).toEqual([]);
    expect(result.page).toMatchObject({ _tag: "GameNotFound", appId: SOH });
    expect(result.start).toMatchObject({ _tag: "GameNotOwned", appId: SOH });
  });
});
