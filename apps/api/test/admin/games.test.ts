import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import {
  Db,
  games,
  gamestoreApps,
  installJobs,
  ownGames,
  saveCloudSettings,
  sessions,
  sharedRuntimes,
  sharedVersions,
  user,
  workers,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type CurrentUserShape,
  AdminRpcs,
  defaultCloudSettings,
  OWN_APP_ID_MIN,
} from "@cg/rpc";
import { and, eq } from "drizzle-orm";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { AdminRpcHandlers } from "../../src/admin/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import {
  loadOwnGameManifests,
  OwnGameCatalog,
} from "../../src/library/OwnGameCatalog";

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

/** Настоящий `games/soh/game.json` — образец для манифестов каталога. */
const [sohManifest] = loadOwnGameManifests(
  join(import.meta.dir, "../../../../games"),
);
if (sohManifest === undefined) throw new Error("games/*/game.json not found");

/**
 * Каталог api: свои сборки alpha и zeta (`OWN_APP_ID_MIN`, `+1`). Строки
 * `own_games` с другим appId каталог не знает (`game.json` убрали).
 */
const catalog = OwnGameCatalog.fromManifests(
  (["alpha", "zeta"] as const).map((slug, i) => ({
    ...sohManifest,
    appId: OWN_APP_ID_MIN + i,
    slug,
  })),
);

const env = Layer.mergeAll(AdminRpcHandlers, RpcMiddlewares).pipe(
  Layer.provide(fakeAuth),
  Layer.provide(catalog),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
) => {
  auth.current = admin;
  return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));
};

const client = RpcTest.makeClient(AdminRpcs);

const insertUser = (db: Db["Service"], id: string, name = id) =>
  db.insert(user).values({ id, name, email: `${id}@example.test` });

const insertGame = (db: Db["Service"], appId: number, name: string) =>
  db.insert(games).values({ appId, name });

const insertWorker = (
  db: Db["Service"],
  values: Partial<typeof workers.$inferInsert> & { id: string },
) =>
  db.insert(workers).values({
    publicIp: "37.153.14.138",
    slots: 2,
    ...values,
  });

const insertSession = (
  db: Db["Service"],
  values: Partial<typeof sessions.$inferInsert> & {
    id: string;
    userId: string;
    appId: number;
  },
) => db.insert(sessions).values(values);

const insertGamestoreApp = (
  db: Db["Service"],
  values: Partial<typeof gamestoreApps.$inferInsert> & {
    workerId: string;
    appId: number;
    sizeBytes: number;
    buildId: string;
  },
) => db.insert(gamestoreApps).values(values);

const insertInstallJob = (
  db: Db["Service"],
  values: Partial<typeof installJobs.$inferInsert> & {
    id: string;
    appId: number;
    userId: string;
  },
) => db.insert(installJobs).values(values);

const insertOwnGame = (
  db: Db["Service"],
  values: Partial<typeof ownGames.$inferInsert> & {
    appId: number;
    slug: string;
    version: string;
  },
) => db.insert(ownGames).values(values);

describe("admin.games", () => {
  /** Библиотека своя у каждого сервера: на w1 (роль gamestore) Balatro и Peglin, w2 без игр. */
  const seedGames = (db: Db["Service"]) =>
    Effect.gen(function* () {
      yield* insertUser(db, "u1", "Alice");
      yield* insertUser(db, "u2", "Bob");
      yield* insertGame(db, 100, "Balatro");
      yield* insertGame(db, 200, "Peglin");
      yield* insertWorker(db, { id: "w1", roles: ["worker", "gamestore"] });
      yield* insertWorker(db, { id: "w2", roles: ["worker", "gamestore"] });
      yield* insertGamestoreApp(db, {
        workerId: "w1",
        appId: 100,
        sizeBytes: 64 * 1024 * 1024,
        buildId: "b1",
      });
      yield* insertGamestoreApp(db, {
        workerId: "w1",
        appId: 200,
        sizeBytes: 317 * 1024 * 1024,
        buildId: "b2",
      });
    });

  /** `deleting_at` строки (сервер, игра). */
  const deletingAtOf = (db: Db["Service"], workerId: string, appId: number) =>
    db
      .select({ deletingAt: gamestoreApps.deletingAt })
      .from(gamestoreApps)
      .where(
        and(
          eq(gamestoreApps.workerId, workerId),
          eq(gamestoreApps.appId, appId),
        ),
      )
      .pipe(Effect.map(([row]) => row?.deletingAt));

  it("games.list: строка на пару сервер–игра, запуски/активные сессии по серверу, служебные пакеты из стат воркера", async () => {
    const now = new Date();
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedGames(db);
        // Peglin стоит и на w2.
        yield* insertGamestoreApp(db, {
          workerId: "w2",
          appId: 200,
          sizeBytes: 300 * 1024 * 1024,
          buildId: "b2",
        });
        // 3 сессии Peglin на w1 (последняя — lastLaunchAt).
        yield* insertSession(db, {
          id: "11111111-1111-1111-1111-111111111111",
          userId: "u1",
          appId: 200,
          workerId: "w1",
          slot: 0,
          state: "ended",
          createdAt: new Date(now.getTime() - 3000),
          endedAt: new Date(now.getTime() - 2000),
          slotReleasedAt: new Date(now.getTime() - 2000),
        });
        yield* insertSession(db, {
          id: "22222222-2222-2222-2222-222222222222",
          userId: "u1",
          appId: 200,
          workerId: "w1",
          slot: 0,
          state: "ended",
          createdAt: new Date(now.getTime() - 2000),
          endedAt: new Date(now.getTime() - 1000),
          slotReleasedAt: new Date(now.getTime() - 1000),
        });
        yield* insertSession(db, {
          id: "33333333-3333-3333-3333-333333333333",
          userId: "u1",
          appId: 200,
          workerId: "w1",
          slot: 0,
          state: "playing",
          createdAt: new Date(now.getTime() - 1000),
        });
        // Одна завершённая сессия Peglin на w2.
        yield* insertSession(db, {
          id: "55555555-5555-5555-5555-555555555555",
          userId: "u2",
          appId: 200,
          workerId: "w2",
          slot: 0,
          state: "ended",
          createdAt: new Date(now.getTime() - 5000),
          endedAt: new Date(now.getTime() - 4000),
          slotReleasedAt: new Date(now.getTime() - 4000),
        });
        // Queued без воркера — ни к одному серверу не относится.
        yield* insertSession(db, {
          id: "44444444-4444-4444-4444-444444444444",
          userId: "u2",
          appId: 200,
          state: "queued",
          createdAt: now,
        });
        // Библиотека w1 (первый по id воркер gamestore): Balatro — его игра,
        // Proton — служебный пакет.
        yield* db
          .update(workers)
          .set({
            statsAt: now,
            stats: {
              cpuPercent: 1,
              memory: { totalBytes: 0, usedBytes: 0, cacheBytes: 0 },
              gpus: [],
              filesystems: [],
              uptimeSeconds: 0,
              library: [
                {
                  appId: 1493710,
                  name: "Proton Experimental",
                  sizeBytes: 1_610_612_736,
                },
                { appId: 100, name: "Balatro", sizeBytes: 64 * 1024 * 1024 },
              ],
            } as never,
          })
          .where(eq(workers.id, "w1"));

        const rpc = yield* client;
        return yield* rpc["admin.games.list"]();
      }),
    );
    // По убыванию размера.
    expect(result.games.map((g) => [g.workerId, g.appId])).toEqual([
      ["w1", 200],
      ["w2", 200],
      ["w1", 100],
    ]);
    const peglinW1 = result.games.find(
      (g) => g.workerId === "w1" && g.appId === 200,
    );
    expect(peglinW1?.launches).toBe(3);
    expect(peglinW1?.activeSessions).toBe(1);
    expect(peglinW1?.lastLaunchAt).toBe(
      new Date(now.getTime() - 1000).toISOString(),
    );
    expect(peglinW1?.installing).toBe(false);
    expect(peglinW1?.deleting).toBe(false);
    const peglinW2 = result.games.find(
      (g) => g.workerId === "w2" && g.appId === 200,
    );
    expect(peglinW2?.launches).toBe(1);
    expect(peglinW2?.activeSessions).toBe(0);
    expect(peglinW2?.lastLaunchAt).toBe(
      new Date(now.getTime() - 5000).toISOString(),
    );
    const balatro = result.games.find((g) => g.appId === 100);
    expect(balatro?.launches).toBe(0);
    expect(balatro?.activeSessions).toBe(0);
    expect(result.service).toEqual({
      count: 1,
      names: ["Proton Experimental"],
      sizeBytes: 1_610_612_736,
    });
  });

  it("games.list: deleteError surfaces the stored reason, null otherwise", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedGames(db);
        yield* db
          .update(gamestoreApps)
          .set({ deleteError: "Игра запущена" })
          .where(eq(gamestoreApps.appId, 100));

        const rpc = yield* client;
        return yield* rpc["admin.games.list"]();
      }),
    );
    const balatro = result.games.find((g) => g.appId === 100);
    expect(balatro?.deleteError).toBe("Игра запущена");
    const peglin = result.games.find((g) => g.appId === 200);
    expect(peglin?.deleteError).toBeNull();
  });

  it("games.delete: a new request clears the previous delete_error immediately", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedGames(db);
        yield* db
          .update(gamestoreApps)
          .set({ deleteError: "Игра запущена" })
          .where(eq(gamestoreApps.appId, 100));

        const started = yield* (yield* client)["admin.games.delete"]({
          workerId: "w1",
          appId: 100,
        });
        const [row] = yield* db
          .select({ deleteError: gamestoreApps.deleteError })
          .from(gamestoreApps)
          .where(eq(gamestoreApps.appId, 100));
        return { started, deleteError: row?.deleteError };
      }),
    );
    expect(result.started).toBe("started");
    expect(result.deleteError).toBeNull();
  });

  it("games.delete: free app marks deleting_at once, active session/job → inUse, unknown → notFound", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedGames(db);
        const rpc = yield* client;

        const started = yield* rpc["admin.games.delete"]({
          workerId: "w1",
          appId: 100,
        });
        const deletingAtFirst = yield* deletingAtOf(db, "w1", 100);
        yield* Effect.sleep("10 millis");
        const startedAgain = yield* rpc["admin.games.delete"]({
          workerId: "w1",
          appId: 100,
        });
        const deletingAtSecond = yield* deletingAtOf(db, "w1", 100);

        yield* insertSession(db, {
          id: "11111111-1111-1111-1111-111111111111",
          userId: "u1",
          appId: 200,
          workerId: "w1",
          slot: 0,
          state: "playing",
        });
        const inUseBySession = yield* rpc["admin.games.delete"]({
          workerId: "w1",
          appId: 200,
        });

        yield* insertInstallJob(db, {
          id: "job-1",
          appId: 100,
          userId: "u1",
          workerId: "w1",
          state: "queued",
        });
        const inUseByJob = yield* rpc["admin.games.delete"]({
          workerId: "w1",
          appId: 100,
        });

        const notFound = yield* rpc["admin.games.delete"]({
          workerId: "w1",
          appId: 1493710,
        });
        // Игра есть, но не на этом сервере.
        const notOnServer = yield* rpc["admin.games.delete"]({
          workerId: "w2",
          appId: 100,
        });

        return {
          started,
          startedAgain,
          inUseBySession,
          inUseByJob,
          notFound,
          notOnServer,
          deletingAtFirst,
          deletingAtSecond,
        };
      }),
    );
    expect(result.started).toBe("started");
    expect(result.deletingAtFirst).not.toBeNull();
    expect(result.startedAgain).toBe("started");
    expect(result.deletingAtSecond?.getTime()).toBe(
      result.deletingAtFirst?.getTime(),
    );
    expect(result.inUseBySession).toBe("inUse");
    expect(result.inUseByJob).toBe("inUse");
    expect(result.notFound).toBe("notFound");
    expect(result.notOnServer).toBe("notFound");
  });

  it("delete is refused while the game runs on that worker", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedGames(db);
        yield* insertGamestoreApp(db, {
          workerId: "w2",
          appId: 200,
          sizeBytes: 317 * 1024 * 1024,
          buildId: "b2",
        });
        // Peglin играют на w1; на w2 его ставят — задача другого сервера.
        yield* insertSession(db, {
          id: "11111111-1111-1111-1111-111111111111",
          userId: "u1",
          appId: 200,
          workerId: "w1",
          slot: 0,
          state: "playing",
        });
        const rpc = yield* client;

        const onW1 = yield* rpc["admin.games.delete"]({
          workerId: "w1",
          appId: 200,
        });
        const onW2 = yield* rpc["admin.games.delete"]({
          workerId: "w2",
          appId: 200,
        });
        return {
          onW1,
          onW2,
          deletingW1: yield* deletingAtOf(db, "w1", 200),
          deletingW2: yield* deletingAtOf(db, "w2", 200),
        };
      }),
    );
    expect(result.onW1).toBe("inUse");
    expect(result.deletingW1).toBeNull();
    expect(result.onW2).toBe("started");
    expect(result.deletingW2).not.toBeNull();
  });

  it("games.delete: an install of the game on another worker does not block", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedGames(db);
        yield* insertInstallJob(db, {
          id: "job-w2",
          appId: 100,
          userId: "u1",
          workerId: "w2",
          state: "running",
        });
        return yield* (yield* client)["admin.games.delete"]({
          workerId: "w1",
          appId: 100,
        });
      }),
    );
    expect(result).toBe("started");
  });

  it("games.delete: ended session still holding a slot (container not released yet) → inUse", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedGames(db);
        // state уже терминальный, но slotReleasedAt ещё null — агент не
        // прислал Stopped/Failed, контейнер на GPU воркера жив.
        yield* insertSession(db, {
          id: "11111111-1111-1111-1111-111111111111",
          userId: "u1",
          appId: 100,
          workerId: "w1",
          slot: 0,
          state: "ended",
          endedAt: new Date(),
        });

        return yield* (yield* client)["admin.games.delete"]({
          workerId: "w1",
          appId: 100,
        });
      }),
    );
    expect(result).toBe("inUse");
  });
});

describe("admin.games (общая библиотека)", () => {
  const GiB = 1024 ** 3;
  const t0 = new Date("2026-12-01T00:00:00Z");
  const at = (hours: number) => new Date(t0.getTime() + hours * 3600_000);

  const insertVersion = (
    db: Db["Service"],
    values: Partial<typeof sharedVersions.$inferInsert> & {
      id: string;
      appId: number;
      buildId: string;
    },
  ) =>
    db.insert(sharedVersions).values({
      path: `games/${values.appId}/${values.buildId}`,
      sizeBytes: 10 * GiB,
      publishedAt: t0,
      ...values,
    });

  const enableShared = (sizeGb: number) =>
    saveCloudSettings({
      ...defaultCloudSettings,
      sharedLibrary: {
        enabled: true,
        nfsExport: "10.77.0.5:/shares/share-1",
        sizeGb,
      },
    });

  /** `deleting_at`/`delete_error` версии. */
  const versionRow = (db: Db["Service"], id: string) =>
    db
      .select({
        deletingAt: sharedVersions.deletingAt,
        deleteError: sharedVersions.deleteError,
      })
      .from(sharedVersions)
      .where(eq(sharedVersions.id, id))
      .pipe(Effect.map(([row]) => row));

  it("games.list: shared is null while the switch is off and the storage is empty", async () => {
    const result = await run(
      Effect.gen(function* () {
        return yield* (yield* client)["admin.games.list"]();
      }),
    );
    expect(result.shared).toBeNull();
  });

  it("lists shared library with used and total", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, "u1");
        yield* insertGame(db, 100, "Balatro");
        yield* insertGame(db, 200, "Peglin");
        yield* insertWorker(db, { id: "sel-1" });
        yield* enableShared(500);
        // У Balatro две версии: старая устарела. У Peglin новая удаляется — старая
        // остаётся свежайшей.
        yield* insertVersion(db, {
          id: "v-old",
          appId: 100,
          buildId: "b1",
          sizeBytes: 10 * GiB,
          publishedAt: at(0),
        });
        yield* insertVersion(db, {
          id: "v-new",
          appId: 100,
          buildId: "b2",
          sizeBytes: 12 * GiB,
          publishedAt: at(5),
        });
        yield* insertVersion(db, {
          id: "p-old",
          appId: 200,
          buildId: "b1",
          sizeBytes: 3 * GiB,
          publishedAt: at(0),
          deleteError: "rm: Device or resource busy",
        });
        yield* insertVersion(db, {
          id: "p-new",
          appId: 200,
          buildId: "b2",
          sizeBytes: 4 * GiB,
          publishedAt: at(5),
          deletingAt: at(6),
        });
        yield* db.insert(sharedRuntimes).values({
          appId: 1628350,
          buildId: "r1",
          path: "runtimes/1628350/r1",
          sizeBytes: 1 * GiB,
          publishedAt: at(0),
        });
        yield* insertSession(db, {
          id: "s1",
          userId: "u1",
          appId: 100,
          workerId: "sel-1",
          state: "ended",
          sharedVersionId: "v-old",
          createdAt: at(1),
        });
        yield* insertSession(db, {
          id: "s2",
          userId: "u1",
          appId: 100,
          workerId: "sel-1",
          slot: 0,
          state: "playing",
          sharedVersionId: "v-old",
          createdAt: at(2),
        });
        // Локальная установка той же игры в счёт версии не идёт.
        yield* insertSession(db, {
          id: "s3",
          userId: "u1",
          appId: 100,
          workerId: "sel-1",
          state: "ended",
          createdAt: at(3),
        });
        return yield* (yield* client)["admin.games.list"]();
      }),
    );
    expect(result.shared).not.toBeNull();
    const shared = result.shared!;
    // Замера с сервера нет — объём из настроек, занято — все версии и рантаймы.
    expect(shared.totalBytes).toBe(500 * GiB);
    expect(shared.usedBytes).toBe((10 + 12 + 3 + 4 + 1) * GiB);
    const byId = new Map(shared.versions.map((v) => [v.id, v]));
    expect(byId.get("v-old")).toEqual({
      id: "v-old",
      appId: 100,
      name: "Balatro",
      buildId: "b1",
      sizeBytes: 10 * GiB,
      publishedAt: at(0).toISOString(),
      lastLaunchAt: at(2).toISOString(),
      launches: 2,
      activeSessions: 1,
      stale: true,
      deleting: false,
      deleteError: null,
    });
    expect(byId.get("v-new")).toMatchObject({
      launches: 0,
      lastLaunchAt: null,
      activeSessions: 0,
      stale: false,
    });
    expect(byId.get("p-old")).toMatchObject({
      stale: false,
      deleting: false,
      deleteError: "rm: Device or resource busy",
    });
    expect(byId.get("p-new")).toMatchObject({ stale: false, deleting: true });
    expect(shared.versions).toHaveLength(4);
  });

  it("games.list: shared stays visible with versions after the switch is off", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertGame(db, 100, "Balatro");
        yield* insertVersion(db, { id: "v1", appId: 100, buildId: "b1" });
        return yield* (yield* client)["admin.games.list"]();
      }),
    );
    expect(result.shared?.versions.map((v) => v.id)).toEqual(["v1"]);
    expect(result.shared?.totalBytes).toBe(
      defaultCloudSettings.sharedLibrary.sizeGb * GiB,
    );
  });

  it("deleteShared refuses a busy version", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, "u1");
        yield* insertGame(db, 100, "Balatro");
        yield* insertGame(db, 200, "Peglin");
        yield* insertWorker(db, { id: "sel-1" });
        yield* insertVersion(db, {
          id: "v-playing",
          appId: 100,
          buildId: "b1",
          deleteError: "старая ошибка",
        });
        yield* insertSession(db, {
          id: "s1",
          userId: "u1",
          appId: 100,
          workerId: "sel-1",
          slot: 0,
          state: "starting",
          sharedVersionId: "v-playing",
        });
        // Сессию в очереди запустят со свежайшей версии игры.
        yield* insertVersion(db, { id: "v-queued", appId: 200, buildId: "b1" });
        // Активная сессия у игрока одна — очередь у другого.
        yield* insertUser(db, "u2");
        yield* insertSession(db, {
          id: "s2",
          userId: "u2",
          appId: 200,
          state: "queued",
        });
        const rpc = yield* client;
        const playing = yield* rpc["admin.games.deleteShared"]({
          versionId: "v-playing",
        });
        const queued = yield* rpc["admin.games.deleteShared"]({
          versionId: "v-queued",
        });
        return {
          playing,
          queued,
          playingRow: yield* versionRow(db, "v-playing"),
          queuedRow: yield* versionRow(db, "v-queued"),
        };
      }),
    );
    expect(result.playing).toBe("inUse");
    expect(result.queued).toBe("inUse");
    expect(result.playingRow).toEqual({
      deletingAt: null,
      deleteError: "старая ошибка",
    });
    expect(result.queuedRow).toEqual({ deletingAt: null, deleteError: null });
  });

  it("deleteShared marks a free version", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, "u1");
        yield* insertGame(db, 100, "Balatro");
        yield* insertWorker(db, { id: "sel-1" });
        // Прошлое удаление не удалось — повтор из админки снимает ошибку.
        yield* insertVersion(db, {
          id: "v1",
          appId: 100,
          buildId: "b1",
          deleteError: "rm: Device or resource busy",
        });
        // Сессия закончилась и слот отпущен — версия свободна.
        yield* insertSession(db, {
          id: "s1",
          userId: "u1",
          appId: 100,
          workerId: "sel-1",
          slot: 0,
          slotReleasedAt: new Date(),
          state: "ended",
          sharedVersionId: "v1",
        });
        const rpc = yield* client;
        const started = yield* rpc["admin.games.deleteShared"]({
          versionId: "v1",
        });
        const first = yield* versionRow(db, "v1");
        yield* Effect.sleep("10 millis");
        const again = yield* rpc["admin.games.deleteShared"]({
          versionId: "v1",
        });
        const second = yield* versionRow(db, "v1");
        const notFound = yield* rpc["admin.games.deleteShared"]({
          versionId: "missing",
        });
        return { started, first, again, second, notFound };
      }),
    );
    expect(result.started).toBe("started");
    expect(result.first?.deletingAt).toBeInstanceOf(Date);
    expect(result.first?.deleteError).toBeNull();
    expect(result.again).toBe("started");
    // Повторный клик не сдвигает очередь удаления оркестратора.
    expect(result.second?.deletingAt?.getTime()).toBe(
      result.first?.deletingAt?.getTime(),
    );
    expect(result.notFound).toBe("notFound");
  });
});

describe("admin.games (свои сборки)", () => {
  const ALPHA = OWN_APP_ID_MIN;
  const ZETA = OWN_APP_ID_MIN + 1;

  const seedOwnGames = (db: Db["Service"]) =>
    Effect.gen(function* () {
      yield* insertUser(db, "u1", "Alice");
      yield* insertUser(db, "u2", "Bob");
      yield* insertGame(db, ALPHA, "Alpha Game");
      yield* insertGame(db, ZETA, "Zeta Game");
      yield* insertOwnGame(db, {
        appId: ALPHA,
        slug: "alpha",
        version: "1.0.0",
      });
      yield* insertOwnGame(db, { appId: ZETA, slug: "zeta", version: "2.0.0" });
    });

  it("admin list shows own games with workers that have the active package", async () => {
    const now = new Date();
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedOwnGames(db);

        // w1 — активный пакет alpha ровно этой версии: считается.
        yield* insertWorker(db, {
          id: "w1",
          roles: ["worker"],
          stats: {
            cpuPercent: 0,
            memory: { totalBytes: 0, usedBytes: 0, cacheBytes: 0 },
            gpus: [],
            filesystems: [],
            uptimeSeconds: 0,
            ownGames: [{ slug: "alpha", version: "1.0.0" }],
          } as never,
        });
        // w2 — устаревшая версия alpha: не считается.
        yield* insertWorker(db, {
          id: "w2",
          roles: ["worker"],
          stats: {
            cpuPercent: 0,
            memory: { totalBytes: 0, usedBytes: 0, cacheBytes: 0 },
            gpus: [],
            filesystems: [],
            uptimeSeconds: 0,
            ownGames: [{ slug: "alpha", version: "0.9.0" }],
          } as never,
        });
        // w3 — роль gamestore, не worker: не считается, даже с подходящим пакетом.
        yield* insertWorker(db, {
          id: "w3",
          roles: ["gamestore"],
          stats: {
            cpuPercent: 0,
            memory: { totalBytes: 0, usedBytes: 0, cacheBytes: 0 },
            gpus: [],
            filesystems: [],
            uptimeSeconds: 0,
            ownGames: [{ slug: "alpha", version: "1.0.0" }],
          } as never,
        });

        // Alpha: одна размещённая сессия (launches/lastLaunchAt) и одна queued (activeSessions).
        yield* insertSession(db, {
          id: "11111111-1111-1111-1111-111111111111",
          userId: "u1",
          appId: ALPHA,
          workerId: "w1",
          slot: 0,
          state: "playing",
          createdAt: new Date(now.getTime() - 1000),
        });
        yield* insertSession(db, {
          id: "22222222-2222-2222-2222-222222222222",
          userId: "u2",
          appId: ALPHA,
          state: "queued",
          createdAt: now,
        });

        const rpc = yield* client;
        return yield* rpc["admin.games.list"]();
      }),
    );

    // По имени: «Alpha Game» раньше «Zeta Game».
    expect(result.own.map((g) => g.name)).toEqual(["Alpha Game", "Zeta Game"]);
    const alpha = result.own.find((g) => g.appId === ALPHA);
    expect(alpha?.slug).toBe("alpha");
    expect(alpha?.version).toBe("1.0.0");
    expect(alpha?.published).toBe(false);
    expect(alpha?.workers).toEqual(["w1"]);
    expect(alpha?.launches).toBe(1);
    expect(alpha?.lastLaunchAt).toBe(
      new Date(now.getTime() - 1000).toISOString(),
    );
    expect(alpha?.activeSessions).toBe(2);
    const zeta = result.own.find((g) => g.appId === ZETA);
    expect(zeta?.workers).toEqual([]);
    expect(zeta?.launches).toBe(0);
    expect(zeta?.lastLaunchAt).toBeNull();
    expect(zeta?.activeSessions).toBe(0);
  });

  it("setPublished: a game the api catalog no longer knows is notFound and stays closed", async () => {
    // Строка в БД есть, а `game.json` из репозитория убрали: открытая, она
    // вела бы с плитки на «игра не найдена».
    const GONE = OWN_APP_ID_MIN + 2;
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedOwnGames(db);
        yield* insertGame(db, GONE, "Gone Game");
        yield* insertOwnGame(db, {
          appId: GONE,
          slug: "gone",
          version: "1.0.0",
        });

        const rpc = yield* client;
        const answer = yield* rpc["admin.games.setPublished"]({
          appId: GONE,
          published: true,
        });
        const [row] = yield* db
          .select({ published: ownGames.published })
          .from(ownGames)
          .where(eq(ownGames.appId, GONE));
        return { answer, published: row?.published };
      }),
    );
    expect(result).toEqual({ answer: "notFound", published: false });
  });

  it("setPublished toggles and returns notFound for unknown appId", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedOwnGames(db);

        const rpc = yield* client;
        const opened = yield* rpc["admin.games.setPublished"]({
          appId: ALPHA,
          published: true,
        });
        const [afterOpen] = yield* db
          .select({ published: ownGames.published })
          .from(ownGames)
          .where(eq(ownGames.appId, ALPHA));
        const closed = yield* rpc["admin.games.setPublished"]({
          appId: ALPHA,
          published: false,
        });
        const [afterClose] = yield* db
          .select({ published: ownGames.published })
          .from(ownGames)
          .where(eq(ownGames.appId, ALPHA));
        const notFound = yield* rpc["admin.games.setPublished"]({
          appId: ALPHA + 100,
          published: true,
        });

        return {
          opened,
          closed,
          notFound,
          publishedAfterOpen: afterOpen?.published,
          publishedAfterClose: afterClose?.published,
        };
      }),
    );
    expect(result.opened).toBe("ok");
    expect(result.publishedAfterOpen).toBe(true);
    expect(result.closed).toBe("ok");
    expect(result.publishedAfterClose).toBe(false);
    expect(result.notFound).toBe("notFound");
  });
});

describe("admin.installs", () => {
  const seedInstalls = (db: Db["Service"]) =>
    Effect.gen(function* () {
      yield* insertUser(db, "u1", "Alice");
      yield* insertUser(db, "u2", "Bob");
      yield* insertGame(db, 100, "Balatro");
      yield* insertGame(db, 200, "Peglin");
      yield* insertGame(db, 300, "Celeste");
      yield* insertWorker(db, { id: "gamestore-1", roles: ["gamestore"] });
    });

  it("installs.list: running с waitingSessions, queued, done за 2 дня, failed за 10 дней не в recent", async () => {
    const now = new Date();
    const dayMs = 24 * 60 * 60 * 1000;
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedInstalls(db);
        yield* insertInstallJob(db, {
          id: "job-running",
          appId: 100,
          userId: "u1",
          state: "running",
          workerId: "gamestore-1",
          stage: "downloading",
          bytesDownloaded: 1000,
          bytesTotal: 2000,
        });
        yield* insertSession(db, {
          id: "11111111-1111-1111-1111-111111111111",
          userId: "u1",
          appId: 100,
          state: "installing",
          installJobId: "job-running",
        });
        yield* insertSession(db, {
          id: "22222222-2222-2222-2222-222222222222",
          userId: "u2",
          appId: 100,
          state: "installing",
          installJobId: "job-running",
        });
        yield* insertInstallJob(db, {
          id: "job-queued",
          appId: 200,
          userId: "u1",
          state: "queued",
        });
        yield* insertInstallJob(db, {
          id: "job-done",
          appId: 300,
          userId: "u1",
          state: "done",
          updatedAt: new Date(now.getTime() - 2 * dayMs),
        });
        yield* insertInstallJob(db, {
          id: "job-failed-old",
          appId: 300,
          userId: "u1",
          state: "failed",
          error: "boom",
          updatedAt: new Date(now.getTime() - 10 * dayMs),
        });

        const rpc = yield* client;
        return yield* rpc["admin.installs.list"]();
      }),
    );
    // Старые сверху среди активных (job-running вставлена раньше job-queued).
    expect(result.active.map((i) => i.id)).toEqual([
      "job-running",
      "job-queued",
    ]);
    const running = result.active.find((i) => i.id === "job-running");
    expect(running?.waitingSessions).toBe(2);
    expect(running?.bytesDownloaded).toBe(1000);
    expect(running?.bytesTotal).toBe(2000);
    expect(running?.stage).toBe("downloading");
    // Новые сверху, только за 7 дней.
    expect(result.recent.map((i) => i.id)).toEqual(["job-done"]);
  });

  it("installs.cancel: активная помечается один раз, done/неизвестная — false", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedInstalls(db);
        yield* insertInstallJob(db, {
          id: "job-running",
          appId: 100,
          userId: "u1",
          state: "running",
          workerId: "gamestore-1",
        });
        yield* insertInstallJob(db, {
          id: "job-done",
          appId: 200,
          userId: "u1",
          state: "done",
        });

        const rpc = yield* client;
        const first = yield* rpc["admin.installs.cancel"]({
          jobId: "job-running",
        });
        const [rowAfterFirst] = yield* db
          .select({ cancelRequestedAt: installJobs.cancelRequestedAt })
          .from(installJobs)
          .where(eq(installJobs.id, "job-running"));
        yield* Effect.sleep("10 millis");
        const second = yield* rpc["admin.installs.cancel"]({
          jobId: "job-running",
        });
        const [rowAfterSecond] = yield* db
          .select({ cancelRequestedAt: installJobs.cancelRequestedAt })
          .from(installJobs)
          .where(eq(installJobs.id, "job-running"));

        const done = yield* rpc["admin.installs.cancel"]({
          jobId: "job-done",
        });
        const unknown = yield* rpc["admin.installs.cancel"]({
          jobId: "no-such-job",
        });

        return {
          first,
          second,
          done,
          unknown,
          cancelRequestedAtFirst: rowAfterFirst?.cancelRequestedAt,
          cancelRequestedAtSecond: rowAfterSecond?.cancelRequestedAt,
        };
      }),
    );
    expect(result.first).toBe(true);
    expect(result.second).toBe(true);
    expect(result.cancelRequestedAtFirst).not.toBeNull();
    expect(result.cancelRequestedAtSecond?.getTime()).toBe(
      result.cancelRequestedAtFirst?.getTime(),
    );
    expect(result.done).toBe(false);
    expect(result.unknown).toBe(false);
  });
});

describe("admin.games/installs access", () => {
  it("player gets Forbidden on every new admin method", async () => {
    const result = await run(
      Effect.gen(function* () {
        auth.current = player;
        const rpc = yield* client;
        const gamesList = yield* Effect.flip(rpc["admin.games.list"]());
        const gamesDelete = yield* Effect.flip(
          rpc["admin.games.delete"]({ workerId: "w1", appId: 100 }),
        );
        const installsList = yield* Effect.flip(rpc["admin.installs.list"]());
        const installsCancel = yield* Effect.flip(
          rpc["admin.installs.cancel"]({ jobId: "x" }),
        );
        const setPublished = yield* Effect.flip(
          rpc["admin.games.setPublished"]({ appId: 100, published: true }),
        );
        const deleteShared = yield* Effect.flip(
          rpc["admin.games.deleteShared"]({ versionId: "v1" }),
        );
        return {
          gamesList,
          gamesDelete,
          installsList,
          installsCancel,
          setPublished,
          deleteShared,
        };
      }),
    );
    expect(result.gamesList._tag).toBe("Forbidden");
    expect(result.gamesDelete._tag).toBe("Forbidden");
    expect(result.installsList._tag).toBe("Forbidden");
    expect(result.installsCancel._tag).toBe("Forbidden");
    expect(result.setPublished._tag).toBe("Forbidden");
    expect(result.deleteShared._tag).toBe("Forbidden");
  });
});
