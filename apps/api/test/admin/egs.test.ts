// RPC `admin.egs.*`/`admin.games.setEgsBlocked`/`admin.users.resetEpic` и
// поле `AdminUser.epic` (план «Epic Games Store», задача 12), по образцу
// games.test.ts/users.test.ts. `setEgsBlocked` проверяется и со
// стороны игрока (`library.list`, `EgsRepo.unavailableReason`/`egsNotRunnable`,
// задача 11) — одним комбинированным окружением (`admin.*` + `library.*`).
import { describe, expect, it } from "bun:test";
import {
  Db,
  egsGames,
  epicAccounts,
  epicRevocations,
  games,
  gamestoreApps,
  user,
  userGames,
  workers,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type CurrentUserShape,
  AdminRpcs,
  EGS_APP_ID_MIN,
  LibraryRpcs,
} from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { AdminRpcHandlers } from "../../src/admin/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { OwnGameCatalog } from "../../src/library/OwnGameCatalog";
import { LibraryRpcHandlers } from "../../src/library/rpc";
import { ProtonDb } from "../../src/steam/ProtonDb";
import { SteamApi } from "../../src/steam/SteamApi";
import { SteamStoreApi } from "../../src/steam/SteamStoreApi";

const admin: CurrentUserShape = {
  id: "u-admin",
  name: "Админ",
  image: null,
  role: "admin",
  steamId: null,
  email: "admin@example.com",
  emailVerified: true,
};
const player: CurrentUserShape = { ...admin, id: "u-player", role: "player" };

const auth = { current: admin as CurrentUserShape | null };
const fakeAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.sync(() => Option.fromNullishOr(auth.current)),
});

const insertUser = (
  db: Db["Service"],
  values: Partial<typeof user.$inferInsert> & { id: string },
) =>
  db.insert(user).values({
    name: values.id,
    email: `${values.id}@example.test`,
    ...values,
  });

/** Строка каталога EGS и `games`, на которую она ссылается (как в library/egsLibrary.test.ts). */
const seedEgsGame = (
  db: Db["Service"],
  appId: number,
  overrides: Partial<typeof egsGames.$inferInsert> = {},
) =>
  Effect.gen(function* () {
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

const ownsAppId = (db: Db["Service"], userId: string, appId: number) =>
  db.insert(userGames).values({ userId, appId });

const seedEpicAccount = (
  db: Db["Service"],
  userId: string,
  overrides: Partial<typeof epicAccounts.$inferInsert> = {},
) =>
  db.insert(epicAccounts).values({
    userId,
    accountId: `epic-${userId}`,
    displayName: "Player",
    sealed: "sealed-refresh-token",
    refreshExpiresAt: new Date("2099-01-01T00:00:00Z"),
    state: "ok",
    ...overrides,
  });

describe("admin.egs / admin.games.setEgsBlocked / admin.users.resetEpic", () => {
  const env = Layer.mergeAll(AdminRpcHandlers, RpcMiddlewares).pipe(
    Layer.provide(fakeAuth),
    Layer.provide(OwnGameCatalog.fromManifests([])),
    Layer.provideMerge(DbTest),
  );
  const run = <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
  ) => {
    auth.current = admin;
    return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));
  };
  const client = RpcTest.makeClient(AdminRpcs);

  it("non-admin is denied on every egs method", async () => {
    const result = await run(
      Effect.gen(function* () {
        auth.current = player;
        const rpc = yield* client;
        const egsGet = yield* Effect.flip(rpc["admin.egs.get"]());
        const egsUpdate = yield* Effect.flip(
          rpc["admin.egs.update"]({ enabled: true }),
        );
        const setEgsBlocked = yield* Effect.flip(
          rpc["admin.games.setEgsBlocked"]({
            appId: EGS_APP_ID_MIN,
            reason: "test",
          }),
        );
        const resetEpic = yield* Effect.flip(
          rpc["admin.users.resetEpic"]({ userId: "u1" }),
        );
        return { egsGet, egsUpdate, setEgsBlocked, resetEpic };
      }),
    );
    expect(result.egsGet._tag).toBe("Forbidden");
    expect(result.egsUpdate._tag).toBe("Forbidden");
    expect(result.setEgsBlocked._tag).toBe("Forbidden");
    expect(result.resetEpic._tag).toBe("Forbidden");
  });

  it("admin.egs.get/update toggles the switch, default is disabled", async () => {
    const result = await run(
      Effect.gen(function* () {
        const rpc = yield* client;
        const before = yield* rpc["admin.egs.get"]();
        const updated = yield* rpc["admin.egs.update"]({ enabled: true });
        const after = yield* rpc["admin.egs.get"]();
        return { before, updated, after };
      }),
    );
    expect(result.before).toEqual({ enabled: false });
    expect(result.updated).toEqual({ enabled: true });
    expect(result.after).toEqual({ enabled: true });
  });

  it("games.list contains EGS games with appName/blockedReason/thirdParty/version and installs, separate from Steam games", async () => {
    const egsAppId = EGS_APP_ID_MIN;
    const steamAppId = 100;
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedEgsGame(db, egsAppId, {
          title: "Alan Wake",
          thirdParty: null,
          buildVersion: "2.1",
        });
        yield* db.insert(games).values({ appId: steamAppId, name: "Balatro" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "37.153.14.138",
          slots: 2,
          roles: ["worker", "gamestore"],
        });
        yield* db.insert(gamestoreApps).values([
          {
            workerId: "w1",
            appId: egsAppId,
            sizeBytes: 123,
            buildId: "egs-b1",
          },
          {
            workerId: "w1",
            appId: steamAppId,
            sizeBytes: 456,
            buildId: "steam-b1",
          },
        ]);

        const rpc = yield* client;
        return yield* rpc["admin.games.list"]();
      }),
    );
    expect(result.games.map((g) => g.appId)).toEqual([steamAppId]);
    expect(result.egs.map((g) => g.appId)).toEqual([egsAppId]);
    const egsRow = result.egs[0];
    expect(egsRow).toMatchObject({
      appId: egsAppId,
      name: "Alan Wake",
      appName: `app-${egsAppId}`,
      blockedReason: null,
      thirdParty: null,
      sizeBytes: 123,
      workerId: "w1",
      // I1 (fix round 1): установленная версия (`gamestore_apps.build_id`
      // этой пары сервер–игра) и версия каталога `Live`
      // (`egs_games.build_version`) — чтобы видеть, что сервер отстал.
      installedVersion: "egs-b1",
      latestVersion: "2.1",
    });
  });

  it("admin.games.delete queues deletion for an EGS install the same way as for a Steam install (I2)", async () => {
    const egsAppId = EGS_APP_ID_MIN;
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedEgsGame(db, egsAppId);
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "37.153.14.138",
          slots: 2,
          roles: ["worker", "gamestore"],
        });
        yield* db.insert(gamestoreApps).values({
          workerId: "w1",
          appId: egsAppId,
          sizeBytes: 1,
          buildId: "egs-b1",
        });

        const rpc = yield* client;
        const started = yield* rpc["admin.games.delete"]({
          workerId: "w1",
          appId: egsAppId,
        });
        const [row] = yield* db
          .select({ deletingAt: gamestoreApps.deletingAt })
          .from(gamestoreApps)
          .where(eq(gamestoreApps.appId, egsAppId));
        return { started, deletingAt: row?.deletingAt };
      }),
    );
    expect(result.started).toBe("started");
    expect(result.deletingAt).not.toBeNull();
  });

  it("setEgsBlocked sets and clears blockedReason; unknown appId updates nothing", async () => {
    const egsAppId = EGS_APP_ID_MIN;
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedEgsGame(db, egsAppId);
        const rpc = yield* client;

        yield* rpc["admin.games.setEgsBlocked"]({
          appId: egsAppId,
          reason: "Жалоба правообладателя",
        });
        const [blocked] = yield* db
          .select({ blockedReason: egsGames.blockedReason })
          .from(egsGames)
          .where(eq(egsGames.appId, egsAppId));

        yield* rpc["admin.games.setEgsBlocked"]({
          appId: egsAppId,
          reason: null,
        });
        const [unblocked] = yield* db
          .select({ blockedReason: egsGames.blockedReason })
          .from(egsGames)
          .where(eq(egsGames.appId, egsAppId));

        // Не существующий appId — не ошибка, просто ничего не меняет.
        yield* rpc["admin.games.setEgsBlocked"]({
          appId: egsAppId + 1,
          reason: "x",
        });

        return { blocked, unblocked };
      }),
    );
    expect(result.blocked?.blockedReason).toBe("Жалоба правообладателя");
    expect(result.unblocked?.blockedReason).toBeNull();
  });

  it("resetEpic unlinks: moves sealed to revocations, removes account, removes EGS library rows, keeps Steam rows", async () => {
    const egsAppId = EGS_APP_ID_MIN;
    const steamAppId = 100;
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, { id: "u1" });
        yield* seedEgsGame(db, egsAppId);
        yield* db.insert(games).values({ appId: steamAppId, name: "Balatro" });
        yield* ownsAppId(db, "u1", egsAppId);
        yield* ownsAppId(db, "u1", steamAppId);
        yield* seedEpicAccount(db, "u1", { sealed: "secret-refresh" });

        const beforeUser = yield* (yield* client)["admin.users.list"]();
        yield* (yield* client)["admin.users.resetEpic"]({ userId: "u1" });
        const afterUser = yield* (yield* client)["admin.users.list"]();

        const account = yield* db
          .select()
          .from(epicAccounts)
          .where(eq(epicAccounts.userId, "u1"));
        const revocations = yield* db
          .select()
          .from(epicRevocations)
          .where(eq(epicRevocations.userId, "u1"));
        const owned = yield* db
          .select({ appId: userGames.appId })
          .from(userGames)
          .where(eq(userGames.userId, "u1"));

        // Нет привязанного аккаунта — не ошибка, просто ничего не делает.
        yield* (yield* client)["admin.users.resetEpic"]({ userId: "u1" });

        return {
          beforeEpic: beforeUser.find((u) => u.id === "u1")?.epic,
          afterEpic: afterUser.find((u) => u.id === "u1")?.epic,
          account,
          revocations,
          owned: owned.map((r) => r.appId).sort(),
        };
      }),
    );
    expect(result.beforeEpic).toMatchObject({ displayName: "Player", state: "ok" });
    expect(result.afterEpic).toBeNull();
    expect(result.account).toEqual([]);
    expect(result.revocations).toHaveLength(1);
    expect(result.revocations[0]?.sealed).toBe("secret-refresh");
    expect(result.owned).toEqual([steamAppId]);
  });
});

describe("admin.games.setEgsBlocked makes the game unavailable in the player's library", () => {
  const dyingSteam = Layer.succeed(
    SteamApi,
    SteamApi.of({
      getOwnedGames: () => Effect.die("not used in adminEgs tests"),
      getAchievementSchema: () => Effect.die("not used in adminEgs tests"),
      getPlayerAchievements: () => Effect.die("not used in adminEgs tests"),
    }),
  );
  const dyingProton = Layer.succeed(
    ProtonDb,
    ProtonDb.of({ fetchTier: () => Effect.die("not used in adminEgs tests") }),
  );
  const dyingStore = Layer.succeed(
    SteamStoreApi,
    SteamStoreApi.of({
      fetchDetails: () => Effect.die("not used in adminEgs tests"),
    }),
  );

  const combinedEnv = Layer.mergeAll(
    AdminRpcHandlers,
    LibraryRpcHandlers,
    RpcMiddlewares,
  ).pipe(
    Layer.provide(fakeAuth),
    Layer.provideMerge(
      Layer.mergeAll(
        dyingSteam,
        dyingProton,
        dyingStore,
        OwnGameCatalog.fromManifests([]),
      ),
    ),
    Layer.provideMerge(DbTest),
  );
  const run = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      Layer.Success<typeof combinedEnv> | Scope.Scope
    >,
  ) => {
    auth.current = admin;
    return Effect.runPromise(
      effect.pipe(Effect.scoped, Effect.provide(combinedEnv)),
    );
  };
  const adminClient = RpcTest.makeClient(AdminRpcs);
  const libraryClient = RpcTest.makeClient(LibraryRpcs);

  it("library.list shows notRunnable with the admin's reason after setEgsBlocked, and null again after unblocking", async () => {
    const egsAppId = EGS_APP_ID_MIN;
    const reason = "Жалоба правообладателя";
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, { id: player.id, steamId: null });
        yield* seedEgsGame(db, egsAppId, { title: "Alan Wake" });
        yield* ownsAppId(db, player.id, egsAppId);
        // Магазин EGS включён — иначе игра не видна вовсе (задача 11).
        yield* (yield* adminClient)["admin.egs.update"]({ enabled: true });

        yield* (yield* adminClient)["admin.games.setEgsBlocked"]({
          appId: egsAppId,
          reason,
        });
        auth.current = player;
        const blockedView = yield* (yield* libraryClient)["library.list"]();

        auth.current = admin;
        yield* (yield* adminClient)["admin.games.setEgsBlocked"]({
          appId: egsAppId,
          reason: null,
        });
        auth.current = player;
        const unblockedView = yield* (yield* libraryClient)["library.list"]();

        return { blockedView, unblockedView };
      }),
    );
    expect(result.blockedView._tag).toBe("Ready");
    expect(result.unblockedView._tag).toBe("Ready");
    if (
      result.blockedView._tag !== "Ready" ||
      result.unblockedView._tag !== "Ready"
    )
      return;
    const blockedEntry = result.blockedView.entries.find(
      (e) => e.appId === egsAppId,
    );
    const unblockedEntry = result.unblockedView.entries.find(
      (e) => e.appId === egsAppId,
    );
    expect(blockedEntry?.notRunnable).toBe(reason);
    expect(unblockedEntry?.notRunnable).toBeUndefined();
  });
});
