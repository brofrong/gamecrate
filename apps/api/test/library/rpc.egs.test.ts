// EGS-игры в библиотеке, на странице игры и в запуске: синхронизация Steam не трогает строки EGS,
// видимость зависит от выключателя, ProtonDB и Steam Store про appId EGS не спрашивают, порядок
// проверок запуска (`SessionRepo.startSession`) для игр EGS.
import { describe, expect, it } from "bun:test";
import {
  antiCheatGames,
  Db,
  egsGames,
  epicAccounts,
  games,
  saveEgsSettings,
  sessions,
  user,
  userGames,
  workerClasses,
  workers,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type CurrentUserShape,
  EGS_APP_ID_MIN,
  egsNotRunnableReason,
  epicDisabledReason,
  epicRelinkReason,
  LibraryRpcs,
  SessionRpcs,
  type SteamUnavailable,
} from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import {
  refreshUserTiers,
  syncLibrary,
} from "../../src/library/LibraryService";
import { LibraryRpcHandlers } from "../../src/library/rpc";
import { SessionEvents } from "../../src/session/SessionEvents";
import { SessionRpcHandlers } from "../../src/session/rpc";
import { SessionWindows } from "../../src/session/SessionWindows";
import * as StageNorms from "../../src/session/StageNorms";
import { ProtonDb } from "../../src/steam/ProtonDb";
import { type OwnedGames, SteamApi } from "../../src/steam/SteamApi";
import { type StoreLookup, SteamStoreApi } from "../../src/steam/SteamStoreApi";
import { noSteamCharts } from "./steamCharts";

const steamUser: CurrentUserShape = {
  id: "u-steam",
  name: "Игрок",
  image: null,
  role: "player",
  steamId: "76561197960287930",
  email: null,
  emailVerified: false,
};
const noSteamUser: CurrentUserShape = {
  ...steamUser,
  id: "u-no-steam",
  steamId: null,
};

const egsAppId = (n: number) => EGS_APP_ID_MIN + n;

/** Управляемый из теста Steam: что вернёт следующий `getOwnedGames`. */
const makeSteam = () => {
  const state = {
    next: Effect.succeed<OwnedGames>({
      _tag: "Games",
      games: [],
    }) as Effect.Effect<OwnedGames, SteamUnavailable>,
  };
  const games = (
    list: ReadonlyArray<{
      appId: number;
      name: string;
      playtimeMinutes: number;
    }>,
  ) => {
    state.next = Effect.succeed({ _tag: "Games", games: list });
  };
  const layer = Layer.succeed(
    SteamApi,
    SteamApi.of({
      getOwnedGames: () => Effect.suspend(() => state.next),
      getAchievementSchema: () => Effect.die("not used in egs library tests"),
      getPlayerAchievements: () => Effect.die("not used in egs library tests"),
    }),
  );
  return { state, games, layer };
};

/** ProtonDB-заглушка: запоминает, для каких appId её спросили. */
const makeProton = () => {
  const calls: Array<number> = [];
  const layer = Layer.succeed(
    ProtonDb,
    ProtonDb.of({
      fetchTier: (appId) =>
        Effect.sync(() => calls.push(appId)).pipe(Effect.as("gold" as const)),
    }),
  );
  return { calls, layer };
};

/** Steam Store-заглушка: считает вызовы (для теста «EGS не ходит в Steam Store»). */
const makeStore = (lookup: StoreLookup = { _tag: "Unavailable" }) => {
  const state = { calls: 0 };
  const layer = Layer.succeed(
    SteamStoreApi,
    SteamStoreApi.of({
      fetchDetails: () => Effect.sync(() => (state.calls++, lookup)),
    }),
  );
  return { state, layer };
};

/** Steam-заглушка без игр: нужна любому Steam-пользователю, чтобы «начальная синхронизация» не дохла. */
const emptySteam = Layer.succeed(
  SteamApi,
  SteamApi.of({
    getOwnedGames: () => Effect.succeed({ _tag: "Games", games: [] }),
    getAchievementSchema: () => Effect.die("not used in egs library tests"),
    getPlayerAchievements: () => Effect.die("not used in egs library tests"),
  }),
);

const dyingStore = Layer.succeed(
  SteamStoreApi,
  SteamStoreApi.of({
    fetchDetails: () => Effect.die("not used in egs library tests"),
  }),
);
const dyingSteam = Layer.succeed(
  SteamApi,
  SteamApi.of({
    getOwnedGames: () => Effect.die("not used in egs library tests"),
    getAchievementSchema: () => Effect.die("not used in egs library tests"),
    getPlayerAchievements: () => Effect.die("not used in egs library tests"),
  }),
);
const dyingProton = Layer.succeed(
  ProtonDb,
  ProtonDb.of({ fetchTier: () => Effect.die("not used in egs library tests") }),
);

const fakeAuth = (current: CurrentUserShape) =>
  Layer.succeed(BetterAuth, {
    handler: async () => new Response(""),
    currentUser: () => Effect.succeed(Option.some(current)),
  });

/** Полное окружение RPC `library.*`: хендлеры + заглушки Steam/Proton/Store/своих игр. */
const libraryEnv = (
  current: CurrentUserShape,
  extra: {
    readonly steam?: Layer.Layer<SteamApi>;
    readonly proton?: Layer.Layer<ProtonDb>;
    readonly store?: Layer.Layer<SteamStoreApi>;
  } = {},
) =>
  Layer.mergeAll(LibraryRpcHandlers, RpcMiddlewares).pipe(
    Layer.provide(fakeAuth(current)),
    Layer.provideMerge(
      Layer.mergeAll(
        extra.steam ?? dyingSteam,
        extra.proton ?? dyingProton,
        extra.store ?? dyingStore,
        noSteamCharts,
      ),
    ),
    Layer.provideMerge(DbTest),
  );

const runLibrary = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    Layer.Success<ReturnType<typeof libraryEnv>> | Scope.Scope
  >,
  current: CurrentUserShape,
  extra?: Parameters<typeof libraryEnv>[1],
) =>
  Effect.runPromise(
    effect.pipe(Effect.scoped, Effect.provide(libraryEnv(current, extra))),
  );

const libraryClient = RpcTest.makeClient(LibraryRpcs);

const insertUser = (u: CurrentUserShape) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(user)
      .values({
        id: u.id,
        name: u.name,
        email: `${u.id}@example.test`,
        steamId: u.steamId,
      })
      .onConflictDoNothing();
  });

/** Строка каталога EGS и `games`, на которую она ссылается. */
const seedEgsGame = (
  appId: number,
  overrides: Partial<typeof egsGames.$inferInsert> = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(games)
      .values({ appId, name: overrides.title ?? `egs-${appId}` });
    yield* db.insert(egsGames).values({
      appId,
      appName: `app-${appId}`,
      namespace: "ns",
      catalogItemId: `cat-${appId}`,
      title: `egs-${appId}`,
      buildVersion: "1",
      ...overrides,
    });
  });

const ownsAppId = (userId: string, appId: number) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(userGames).values({ userId, appId });
  });

const seedEpicAccount = (
  userId: string,
  overrides: Partial<typeof epicAccounts.$inferInsert> = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(epicAccounts).values({
      userId,
      accountId: `epic-${userId}`,
      displayName: "Player",
      sealed: "irrelevant-for-this-test",
      refreshExpiresAt: new Date("2099-01-01T00:00:00Z"),
      state: "ok",
      ...overrides,
    });
  });

const epicAccountRow = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(epicAccounts)
      .where(eq(epicAccounts.userId, userId));
    return row;
  });

const userOwns = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ appId: userGames.appId })
      .from(userGames)
      .where(eq(userGames.userId, userId))
      .orderBy(userGames.appId);
    return rows.map((row) => row.appId);
  });

describe("EGS: синхронизация Steam сохраняет строки библиотеки EGS", () => {
  it("Steam library sync keeps EGS rows", async () => {
    const steam = makeSteam();
    steam.games([{ appId: 10, name: "Hades", playtimeMinutes: 5 }]);
    const egs = egsAppId(1);
    const owned = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* insertUser(steamUser);
          yield* seedEgsGame(egs);
          yield* ownsAppId(steamUser.id, egs);
          yield* syncLibrary(steamUser.id, steamUser.steamId!);
          return yield* userOwns(steamUser.id);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(steam.layer, DbTest))),
    );
    expect(owned).toEqual([10, egs]);
  });
});

describe("EGS: видимость в библиотеке", () => {
  it("library shows EGS games with Epic cover and notRunnable", async () => {
    const egs = egsAppId(2);
    const view = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs, {
          title: "Alan Wake",
          coverUrl: "https://epic.example/cover.jpg",
          thirdParty: "EpicLauncher",
        });
        yield* ownsAppId(steamUser.id, egs);
        return yield* (yield* libraryClient)["library.list"]();
      }),
      steamUser,
      { steam: emptySteam },
    );
    expect(view._tag).toBe("Ready");
    if (view._tag !== "Ready") return;
    const entry = view.entries.find((e) => e.appId === egs);
    expect(entry).toMatchObject({
      name: "Alan Wake",
      coverUrl: "https://epic.example/cover.jpg",
      protonTier: "pending",
      notRunnable: egsNotRunnableReason,
    });
  });

  it("disabled switch hides EGS games and epic state", async () => {
    const egs = egsAppId(3);
    const view = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        // Настройки не сохранялись — выключатель по умолчанию false.
        yield* seedEgsGame(egs);
        yield* ownsAppId(steamUser.id, egs);
        yield* seedEpicAccount(steamUser.id);
        return yield* (yield* libraryClient)["library.list"]();
      }),
      steamUser,
      { steam: emptySteam },
    );
    expect(view._tag).toBe("Ready");
    if (view._tag !== "Ready") return;
    expect(view.entries.some((e) => e.appId === egs)).toBe(false);
    expect(view.epic).toBeUndefined();
  });

  it("user without Steam but with Epic gets a non-empty library", async () => {
    const egs = egsAppId(4);
    const view = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(noSteamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs, { title: "Control" });
        yield* ownsAppId(noSteamUser.id, egs);
        yield* seedEpicAccount(noSteamUser.id);
        return yield* (yield* libraryClient)["library.list"]();
      }),
      noSteamUser,
    );
    expect(view._tag).toBe("Ready");
    if (view._tag !== "Ready") return;
    expect(view.entries.length).toBeGreaterThan(0);
    expect(
      view.entries.some((e) => e.appId === egs && e.name === "Control"),
    ).toBe(true);
  });
});

describe("EGS: запрос синхронизации по сроку", () => {
  it("stale Epic library requests a sync once", async () => {
    const result = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(steamUser.id); // syncedAt/syncRequestedAt — null, значит устарела.
        const rpc = yield* libraryClient;
        yield* rpc["library.list"]();
        const afterFirst = yield* epicAccountRow(steamUser.id);
        yield* rpc["library.list"]();
        const afterSecond = yield* epicAccountRow(steamUser.id);
        return { afterFirst, afterSecond };
      }),
      steamUser,
      { steam: emptySteam },
    );
    expect(result.afterFirst?.syncRequestedAt).not.toBeNull();
    // Запрос уже стоит — второй вызов его не трогает (ставится один раз).
    expect(result.afterSecond?.syncRequestedAt?.getTime()).toBe(
      result.afterFirst?.syncRequestedAt?.getTime(),
    );
  });

  it("fresh library requests nothing", async () => {
    const row = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(steamUser.id, { syncedAt: new Date() });
        yield* (yield* libraryClient)["library.list"]();
        return yield* epicAccountRow(steamUser.id);
      }),
      steamUser,
      { steam: emptySteam },
    );
    expect(row?.syncRequestedAt).toBeNull();
  });

  it("syncedAt just over 6h old requests a sync", async () => {
    const row = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(steamUser.id, {
          syncedAt: new Date(Date.now() - (6 * 60 * 60 * 1000 + 60_000)),
        });
        yield* (yield* libraryClient)["library.list"]();
        return yield* epicAccountRow(steamUser.id);
      }),
      steamUser,
      { steam: emptySteam },
    );
    expect(row?.syncRequestedAt).not.toBeNull();
  });

  it("syncedAt just under 6h old requests nothing", async () => {
    const row = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(steamUser.id, {
          syncedAt: new Date(Date.now() - (6 * 60 * 60 * 1000 - 60_000)),
        });
        yield* (yield* libraryClient)["library.list"]();
        return yield* epicAccountRow(steamUser.id);
      }),
      steamUser,
      { steam: emptySteam },
    );
    expect(row?.syncRequestedAt).toBeNull();
  });

  it("relink account requests nothing", async () => {
    const row = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(steamUser.id, {
          state: "relink",
          syncedAt: new Date(Date.now() - 7 * 60 * 60 * 1000),
        });
        yield* (yield* libraryClient)["library.list"]();
        return yield* epicAccountRow(steamUser.id);
      }),
      steamUser,
      { steam: emptySteam },
    );
    expect(row?.syncRequestedAt).toBeNull();
  });

  it("disabled store requests nothing", async () => {
    const row = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        // Магазин не включали — выключен по умолчанию.
        yield* seedEpicAccount(steamUser.id, {
          syncedAt: new Date(Date.now() - 7 * 60 * 60 * 1000),
        });
        yield* (yield* libraryClient)["library.list"]();
        return yield* epicAccountRow(steamUser.id);
      }),
      steamUser,
      { steam: emptySteam },
    );
    expect(row?.syncRequestedAt).toBeNull();
  });
});

describe("EGS: тиры ProtonDB", () => {
  it("ProtonDB refresh never asks for EGS appIds", async () => {
    const proton = makeProton();
    const egs = egsAppId(5);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* insertUser(steamUser);
          const db = yield* Db;
          yield* db.insert(games).values({ appId: 10, name: "Hades" });
          yield* db
            .insert(userGames)
            .values({ userId: steamUser.id, appId: 10 });
          yield* seedEgsGame(egs);
          yield* ownsAppId(steamUser.id, egs);
          yield* refreshUserTiers(steamUser.id);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(proton.layer, DbTest))),
    );
    expect(proton.calls).toContain(10);
    expect(proton.calls).not.toContain(egs);
  });
});

describe("EGS: страница игры", () => {
  it("gameView for EGS does not call Steam Store", async () => {
    const store = makeStore({ _tag: "Found", details: undefined as never });
    const egs = egsAppId(6);
    const view = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs, {
          title: "Control",
          developer: "Remedy",
          description: "Описание Epic",
          heroUrl: "https://epic.example/hero.jpg",
        });
        yield* ownsAppId(steamUser.id, egs);
        return yield* (yield* libraryClient)["library.game"]({ appId: egs });
      }),
      steamUser,
      { store: store.layer },
    );
    expect(store.state.calls).toBe(0);
    expect(view.details).toBeNull();
    expect(view.achievements).toEqual({ _tag: "None" });
    expect(view.own).toBeNull();
    expect(view.egs).toEqual({
      appName: `app-${egs}`,
      developer: "Remedy",
      description: "Описание Epic",
      heroUrl: "https://epic.example/hero.jpg",
      notRunnable: null,
    });
    expect(view.inLibrary).toBe(true);
  });

  it("античит игры Epic находится по namespace", async () => {
    const egs = egsAppId(16);
    const view = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs, { title: "VALORANT", namespace: "val-ns" });
        yield* ownsAppId(steamUser.id, egs);
        const db = yield* Db;
        yield* db.insert(antiCheatGames).values({
          store: "epic",
          storeId: "val-ns",
          antiCheats: ["Vanguard"],
        });
        return yield* (yield* libraryClient)["library.game"]({ appId: egs });
      }),
      steamUser,
    );
    expect(view.risk).toEqual({ _tag: "AntiCheat", names: ["Vanguard"] });
  });

  it("switch off hides the EGS game page (GameNotFound)", async () => {
    const egs = egsAppId(7);
    const exit = await runLibrary(
      Effect.gen(function* () {
        yield* insertUser(steamUser);
        // Настройки не сохранялись — выключатель по умолчанию false.
        yield* seedEgsGame(egs);
        yield* ownsAppId(steamUser.id, egs);
        return yield* Effect.exit(
          (yield* libraryClient)["library.game"]({ appId: egs }),
        );
      }),
      steamUser,
    );
    expect(exit._tag).toBe("Failure");
    expect(JSON.stringify(exit)).toContain("GameNotFound");
  });
});

describe("EGS: обложки в «Недавних» и «В тренде»", () => {
  it("recent entry for an EGS game uses the Epic cover, not the Steam CDN", async () => {
    const egs = egsAppId(8);
    const entries = await runLibrary(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs, {
          coverUrl: "https://epic.example/recent.jpg",
        });
        yield* db.insert(sessions).values({
          id: "s-egs-recent",
          userId: steamUser.id,
          appId: egs,
          state: "ended",
          createdAt: new Date("2026-01-01T00:00:00Z"),
          endedAt: new Date("2026-01-01T00:05:00Z"),
        });
        return yield* (yield* libraryClient)["library.recent"]();
      }),
      steamUser,
      { steam: emptySteam },
    );
    const entry = entries.find((e) => e.appId === egs);
    expect(entry?.coverUrl).toBe("https://epic.example/recent.jpg");
    expect(entry?.coverUrl).not.toContain("steamstatic.com");
  });

  it("recent entry for an EGS game without a catalog cover is empty, never a Steam URL", async () => {
    const egs = egsAppId(9);
    const entries = await runLibrary(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs); // coverUrl не задан.
        yield* db.insert(sessions).values({
          id: "s-egs-recent-nocover",
          userId: steamUser.id,
          appId: egs,
          state: "ended",
          createdAt: new Date("2026-01-02T00:00:00Z"),
          endedAt: new Date("2026-01-02T00:05:00Z"),
        });
        return yield* (yield* libraryClient)["library.recent"]();
      }),
      steamUser,
      { steam: emptySteam },
    );
    const entry = entries.find((e) => e.appId === egs);
    expect(entry?.coverUrl).toBe("");
  });

  it("trending entry for an EGS game uses the Epic cover, not the Steam CDN", async () => {
    const egs = egsAppId(15);
    const view = await runLibrary(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(steamUser);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs, {
          coverUrl: "https://epic.example/trending.jpg",
        });
        yield* db.insert(sessions).values({
          id: "s-egs-trending",
          userId: steamUser.id,
          appId: egs,
          state: "playing",
          createdAt: new Date(),
        });
        return yield* (yield* libraryClient)["library.trending"]();
      }),
      steamUser,
      { steam: emptySteam },
    );
    const entry = view.crate.find((e) => e.appId === egs);
    expect(entry?.coverUrl).toBe("https://epic.example/trending.jpg");
    expect(entry?.coverUrl).not.toContain("steamstatic.com");
  });
});

// Окружение RPC `session.*` для запуска EGS-игр.
const player = (id: string): CurrentUserShape => ({
  id,
  name: id,
  image: null,
  role: "player",
  steamId: null,
  email: null,
  emailVerified: false,
});
const alice = player("u-alice-egs");

const sessionAuth = { current: alice as CurrentUserShape };
const fakeSessionAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.sync(() => Option.some(sessionAuth.current)),
});
const sessionEnv = Layer.mergeAll(SessionRpcHandlers, RpcMiddlewares).pipe(
  Layer.provide(fakeSessionAuth),
  Layer.provide(SessionEvents.layer),
  Layer.provide(
    Layer.succeed(SessionWindows, {
      ask: () => Effect.die("SessionWindows called"),
    }),
  ),
  Layer.provideMerge(DbTest),
);
const runSession = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof sessionEnv> | Scope.Scope>,
) => {
  sessionAuth.current = alice;
  StageNorms.clearCache();
  return Effect.runPromise(
    effect.pipe(Effect.scoped, Effect.provide(sessionEnv)),
  );
};
const sessionClient = RpcTest.makeClient(SessionRpcs);

/**
 * Воркер, которому годится игра EGS (класс «Стандарт», подключён недавно,
 * агент сообщил `versions.egs`).
 */
const seedWorker = Effect.gen(function* () {
  const db = yield* Db;
  const [cls] = yield* db.select().from(workerClasses);
  yield* db.insert(workers).values({
    id: "w-egs",
    publicIp: "203.0.113.9",
    slots: 1,
    roles: ["worker"],
    classId: cls!.id,
    lastSeenAt: new Date(),
    versions: {
      agentCommit: "abc1234",
      sessionImage: "cg-session:test",
      driver: null,
      steamClientBuiltAt: null,
      egs: true,
    },
  });
});

const seedSessionUser = Effect.gen(function* () {
  const db = yield* Db;
  yield* db.insert(user).values({
    id: alice.id,
    name: alice.name,
    email: `${alice.id}@example.test`,
  });
});

describe("EGS: запуск сессии", () => {
  it("linked account starts a session", async () => {
    const egs = egsAppId(10);
    const result = await runSession(
      Effect.gen(function* () {
        yield* seedSessionUser;
        yield* seedWorker;
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs);
        yield* ownsAppId(alice.id, egs);
        yield* seedEpicAccount(alice.id);
        return yield* (yield* sessionClient)["session.start"]({ appId: egs });
      }),
    );
    expect(result.appId).toBe(egs);
    expect(result.state).toBe("queued");
  });

  it("account needing relink fails with EpicUnavailable(epicRelinkReason)", async () => {
    const egs = egsAppId(11);
    const failure = await runSession(
      Effect.gen(function* () {
        yield* seedSessionUser;
        yield* seedWorker;
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs);
        yield* ownsAppId(alice.id, egs);
        yield* seedEpicAccount(alice.id, { state: "relink" });
        return yield* Effect.flip(
          (yield* sessionClient)["session.start"]({ appId: egs }),
        );
      }),
    );
    expect(failure._tag).toBe("EpicUnavailable");
    expect(failure._tag === "EpicUnavailable" && failure.reason).toBe(
      epicRelinkReason,
    );
  });

  it("disabled store fails with EpicUnavailable(epicDisabledReason)", async () => {
    const egs = egsAppId(12);
    const failure = await runSession(
      Effect.gen(function* () {
        yield* seedSessionUser;
        yield* seedWorker;
        // Магазин не включали — выключен по умолчанию.
        yield* seedEgsGame(egs);
        yield* ownsAppId(alice.id, egs);
        return yield* Effect.flip(
          (yield* sessionClient)["session.start"]({ appId: egs }),
        );
      }),
    );
    expect(failure._tag).toBe("EpicUnavailable");
    expect(failure._tag === "EpicUnavailable" && failure.reason).toBe(
      epicDisabledReason,
    );
  });

  it("blocked game fails with EpicUnavailable carrying its own reason", async () => {
    const egs = egsAppId(13);
    const adminReason = "Игра временно отключена администратором";
    const failure = await runSession(
      Effect.gen(function* () {
        yield* seedSessionUser;
        yield* seedWorker;
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs, { blockedReason: adminReason });
        yield* ownsAppId(alice.id, egs);
        yield* seedEpicAccount(alice.id);
        return yield* Effect.flip(
          (yield* sessionClient)["session.start"]({ appId: egs }),
        );
      }),
    );
    expect(failure._tag).toBe("EpicUnavailable");
    expect(failure._tag === "EpicUnavailable" && failure.reason).toBe(
      adminReason,
    );
  });

  it("an active session survives the switch being turned off mid-session", async () => {
    const egs = egsAppId(16);
    const result = await runSession(
      Effect.gen(function* () {
        yield* seedSessionUser;
        yield* seedWorker;
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs);
        yield* ownsAppId(alice.id, egs);
        yield* seedEpicAccount(alice.id);
        const started = yield* (yield* sessionClient)["session.start"]({
          appId: egs,
        });
        // Переключатель выключили, пока сессия уже идёт — play не должен прерывать её,
        // вернув EpicUnavailable.
        yield* saveEgsSettings({ enabled: false });
        return {
          started,
          again: yield* (yield* sessionClient)["session.start"]({ appId: egs }),
        };
      }),
    );
    expect(result.again.id).toBe(result.started.id);
    expect(result.again.appId).toBe(egs);
  });

  it("game not in the library fails with GameNotOwned", async () => {
    const egs = egsAppId(14);
    const failure = await runSession(
      Effect.gen(function* () {
        yield* seedSessionUser;
        yield* seedWorker;
        yield* saveEgsSettings({ enabled: true });
        yield* seedEgsGame(egs);
        yield* seedEpicAccount(alice.id);
        // Строки user_games для egs нет — игра не куплена/не выдана.
        return yield* Effect.flip(
          (yield* sessionClient)["session.start"]({ appId: egs }),
        );
      }),
    );
    expect(failure._tag).toBe("GameNotOwned");
  });
});
