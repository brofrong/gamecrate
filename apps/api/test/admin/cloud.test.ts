// RPC `admin.cloud.*` (блок «Облако Selectel»): только БД, к Selectel ходит оркестратор, не api.
import { describe, expect, it } from "bun:test";
import { cloudServers, Db, saveCloudSettings, settings } from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  AdminRpcs,
  cloudStatusKey,
  type CloudSettings,
  type CurrentUserShape,
  defaultCloudSettings,
} from "@cg/rpc";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { adminCloudArchive, adminCloudGet } from "../../src/admin/cloud";
import { AdminRpcHandlers } from "../../src/admin/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { PackageStore } from "../../src/ownGames/PackageStore";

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

const env = Layer.mergeAll(AdminRpcHandlers, RpcMiddlewares).pipe(
  Layer.provide(fakeAuth),
  Layer.provide(PackageStore.none),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
) => {
  auth.current = admin;
  return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));
};

const client = RpcTest.makeClient(AdminRpcs);

/** Момент МСК (UTC+3, без перехода на летнее время) как `Date` в UTC. */
const msk = (
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
): Date =>
  new Date(Date.UTC(year, monthIndex, day, hour, minute) - 3 * 60 * 60 * 1000);

/** `adminCloudGet`/вставки в `cloud_servers` напрямую на чистой тестовой БД (без RPC/auth —
 * расход и список серверов не завязаны на текущего пользователя). */
const runDb = <A, E>(effect: Effect.Effect<A, E, Db | Scope.Scope>) =>
  Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(DbTest)));

describe("admin.cloud", () => {
  it("get returns defaults and empty list", async () => {
    const result = await run(
      Effect.gen(function* () {
        const rpc = yield* client;
        return yield* rpc["admin.cloud.get"]();
      }),
    );
    expect(result.settings).toEqual(defaultCloudSettings);
    expect(result.status).toBeNull();
    expect(result.servers).toEqual([]);
    expect(result.spend).toEqual({ todayRub: 0, monthRub: 0 });
    expect(result.archivedCount).toBe(0);
    expect(result.sharedSpace).toBeNull();
  });

  it("get reports shared library space when the mode is on", async () => {
    const result = await runDb(
      Effect.gen(function* () {
        yield* saveCloudSettings({
          ...defaultCloudSettings,
          sharedLibrary: {
            enabled: true,
            nfsExport: "10.77.0.250:/srv/library",
            sizeGb: 2048,
          },
        });
        return yield* adminCloudGet(new Date("2026-12-15T10:00:00.000Z"));
      }),
    );
    const total = 2048 * 1024 ** 3;
    expect(result.sharedSpace).toEqual({
      totalBytes: total,
      usedBytes: 0,
      freeBytes: total,
      measured: false,
    });
  });

  it("update saves and get returns it", async () => {
    const input: CloudSettings = {
      ...defaultCloudSettings,
      enabled: true,
      minServers: 1,
      maxServers: 3,
      pricePerHourRub: 25,
    };
    const result = await run(
      Effect.gen(function* () {
        const rpc = yield* client;
        const updated = yield* rpc["admin.cloud.update"](input);
        const got = yield* rpc["admin.cloud.get"]();
        return { updated, settings: got.settings };
      }),
    );
    expect(result.updated).toEqual(input);
    expect(result.settings).toEqual(input);
  });

  it("updates shared library settings", async () => {
    const input: CloudSettings = {
      ...defaultCloudSettings,
      sharedLibrary: {
        enabled: true,
        nfsExport: "10.77.0.5:/shares/share-1a2b",
        sizeGb: 2000,
      },
    };
    const result = await run(
      Effect.gen(function* () {
        const rpc = yield* client;
        const updated = yield* rpc["admin.cloud.update"](input);
        const got = yield* rpc["admin.cloud.get"]();
        return { updated, settings: got.settings };
      }),
    );
    expect(result.updated).toEqual(input);
    expect(result.settings.sharedLibrary).toEqual(input.sharedLibrary);
  });

  it("rejects enabling without export", async () => {
    const result = await run(
      Effect.gen(function* () {
        const rpc = yield* client;
        const exit = yield* Effect.exit(
          rpc["admin.cloud.update"]({
            ...defaultCloudSettings,
            sharedLibrary: { enabled: true, nfsExport: "", sizeGb: 1000 },
          }),
        );
        const got = yield* rpc["admin.cloud.get"]();
        return { exit, settings: got.settings };
      }),
    );
    expect(result.exit._tag).toBe("Failure");
    expect(result.settings.sharedLibrary).toEqual(
      defaultCloudSettings.sharedLibrary,
    );
  });

  it("get marks servers created in shared library mode", async () => {
    const result = await runDb(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(cloudServers).values([
          {
            name: "sel-shared",
            state: "ready",
            imageId: "img",
            flavorId: "flavor",
            sharedLibrary: true,
          },
          {
            name: "sel-local",
            state: "ready",
            imageId: "img",
            flavorId: "flavor",
          },
        ]);
        return yield* adminCloudGet(new Date());
      }),
    );
    const byName = new Map(result.servers.map((s) => [s.name, s]));
    expect(byName.get("sel-shared")?.sharedLibrary).toBe(true);
    expect(byName.get("sel-local")?.sharedLibrary).toBe(false);
  });

  it("update above ip quota is rejected", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(settings).values({
          key: cloudStatusKey,
          value: {
            checkedAt: new Date().toISOString(),
            error: null,
            pausedUntil: null,
            tokenExpiresAt: null,
            floatingIpQuota: 5,
            infra: null,
            createFailures: 0,
            errorKind: null,
          },
        });
        const rpc = yield* client;
        return yield* rpc["admin.cloud.update"]({
          ...defaultCloudSettings,
          minServers: 0,
          maxServers: 5, // квота 5 → максимум допустим только 4
        });
      }),
    );
    expect(result).toBe("maxAboveQuota");
  });

  it("update with unlimited ip quota (-1) is accepted", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(settings).values({
          key: cloudStatusKey,
          value: {
            checkedAt: new Date().toISOString(),
            error: null,
            pausedUntil: null,
            tokenExpiresAt: null,
            floatingIpQuota: -1, // OpenStack: -1 — квоты нет
            infra: null,
            createFailures: 0,
            errorKind: null,
          },
        });
        const rpc = yield* client;
        return yield* rpc["admin.cloud.update"]({
          ...defaultCloudSettings,
          minServers: 0,
          maxServers: 5,
        });
      }),
    );
    expect(result).toMatchObject({ maxServers: 5 });
  });

  it("addServer inserts requested row and refuses at max", async () => {
    const result = await run(
      Effect.gen(function* () {
        const rpc = yield* client;
        yield* rpc["admin.cloud.update"]({
          ...defaultCloudSettings,
          minServers: 0,
          maxServers: 1,
          imageId: "img-1",
          flavorId: "flavor-1",
        });
        const first = yield* rpc["admin.cloud.addServer"]();
        const second = yield* rpc["admin.cloud.addServer"]();
        const view = yield* rpc["admin.cloud.get"]();
        return { first, second, view };
      }),
    );
    expect(result.first).toBe("ok");
    expect(result.second).toBe("atMax");
    expect(result.view.servers).toHaveLength(1);
    expect(result.view.servers[0]!.state).toBe("requested");
    expect(result.view.servers[0]!.name).toMatch(/^sel-/);
    expect(result.view.servers[0]!.deleteRequested).toBe(false);
    expect(result.view.servers[0]!.busy).toBe(false);
  });

  it("deleteServer marks deleteRequestedAt", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        const [row] = yield* db
          .insert(cloudServers)
          .values({
            name: "sel-test1",
            state: "ready",
            imageId: "img",
            flavorId: "flavor",
          })
          .returning({ id: cloudServers.id });
        const rpc = yield* client;
        const ok = yield* rpc["admin.cloud.deleteServer"]({ id: row!.id });
        const again = yield* rpc["admin.cloud.deleteServer"]({ id: row!.id });
        const notFound = yield* rpc["admin.cloud.deleteServer"]({
          id: "00000000-0000-0000-0000-000000000000",
        });
        const view = yield* rpc["admin.cloud.get"]();
        return {
          ok,
          again,
          notFound,
          server: view.servers.find((s) => s.id === row!.id),
        };
      }),
    );
    expect(result.ok).toBe("ok");
    expect(result.again).toBe("ok");
    expect(result.notFound).toBe("notFound");
    expect(result.server?.deleteRequested).toBe(true);
  });

  it("player gets Forbidden on every admin.cloud method", async () => {
    const result = await run(
      Effect.gen(function* () {
        auth.current = player;
        const rpc = yield* client;
        const get = yield* Effect.flip(rpc["admin.cloud.get"]());
        const update = yield* Effect.flip(
          rpc["admin.cloud.update"](defaultCloudSettings),
        );
        const add = yield* Effect.flip(rpc["admin.cloud.addServer"]());
        const del = yield* Effect.flip(
          rpc["admin.cloud.deleteServer"]({ id: "x" }),
        );
        return { get, update, add, del };
      }),
    );
    expect(result.get._tag).toBe("Forbidden");
    expect(result.update._tag).toBe("Forbidden");
    expect(result.add._tag).toBe("Forbidden");
    expect(result.del._tag).toBe("Forbidden");
  });

  it("deleting/failed rows stay visible regardless of age", async () => {
    const result = await runDb(
      Effect.gen(function* () {
        const db = yield* Db;
        const [deleting] = yield* db
          .insert(cloudServers)
          .values({
            name: "sel-deleting",
            state: "deleting",
            imageId: "img",
            flavorId: "flavor",
            deleteRequestedAt: new Date(),
          })
          .returning({ id: cloudServers.id });
        const [failed] = yield* db
          .insert(cloudServers)
          .values({
            name: "sel-failed",
            state: "failed",
            imageId: "img",
            flavorId: "flavor",
            error: "Selectel: quota exceeded",
          })
          .returning({ id: cloudServers.id });
        const view = yield* adminCloudGet(new Date());
        return {
          deleting: view.servers.find((s) => s.id === deleting!.id),
          failed: view.servers.find((s) => s.id === failed!.id),
        };
      }),
    );
    expect(result.deleting?.state).toBe("deleting");
    expect(result.deleting?.deleteRequested).toBe(true);
    expect(result.failed?.state).toBe("failed");
    expect(result.failed?.error).toBe("Selectel: quota exceeded");
  });
});

describe("admin.cloud archive", () => {
  it("get hides deleted servers and counts them", async () => {
    const now = new Date();
    const result = await runDb(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(cloudServers).values([
          { name: "sel-ready", state: "ready", imageId: "i", flavorId: "f" },
          { name: "sel-failed", state: "failed", imageId: "i", flavorId: "f" },
          {
            name: "sel-del1",
            state: "deleted",
            imageId: "i",
            flavorId: "f",
            deletedAt: new Date(now.getTime() - 60_000),
          },
          {
            name: "sel-del2",
            state: "deleted",
            imageId: "i",
            flavorId: "f",
            deletedAt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
          },
        ]);
        return yield* adminCloudGet(now);
      }),
    );
    expect(result.servers.map((s) => s.name).sort()).toEqual([
      "sel-failed",
      "sel-ready",
    ]);
    expect(result.archivedCount).toBe(2);
  });

  it("archive returns the latest 100 deleted servers by deletedAt desc", async () => {
    const base = Date.UTC(2026, 11, 1);
    const result = await runDb(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(cloudServers).values(
          Array.from({ length: 101 }, (_, i) => ({
            name: `sel-${String(i).padStart(3, "0")}`,
            state: "deleted" as const,
            imageId: "i",
            flavorId: "f",
            createdAt: new Date(base + i * 60_000),
            deletedAt: new Date(base + i * 60_000 + 30_000),
          })),
        );
        yield* db.insert(cloudServers).values({
          name: "sel-live",
          state: "ready",
          imageId: "i",
          flavorId: "f",
        });
        return yield* adminCloudArchive();
      }),
    );
    expect(result).toHaveLength(100);
    expect(result[0]).toEqual({
      id: expect.any(String),
      name: "sel-100",
      workerId: null,
      createdAt: new Date(base + 100 * 60_000).toISOString(),
      readyAt: null,
      deletedAt: new Date(base + 100 * 60_000 + 30_000).toISOString(),
      error: null,
    });
    expect(result[99]!.name).toBe("sel-001");
    expect(result.some((s) => s.name === "sel-live")).toBe(false);
  });

  it("archive over rpc: admin gets the list, player gets Forbidden", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(cloudServers).values({
          name: "sel-gone",
          state: "deleted",
          imageId: "i",
          flavorId: "f",
          deletedAt: new Date(),
          error: "Selectel: boom",
        });
        const rpc = yield* client;
        const list = yield* rpc["admin.cloud.archive"]();
        auth.current = player;
        const forbidden = yield* Effect.flip(rpc["admin.cloud.archive"]());
        return { list, forbidden };
      }),
    );
    expect(result.list.map((s) => [s.name, s.error])).toEqual([
      ["sel-gone", "Selectel: boom"],
    ]);
    expect(result.forbidden._tag).toBe("Forbidden");
  });
});

describe("admin.cloud spend", () => {
  const price = 97;

  it("a session fully inside today counts whole clock hours it touches", async () => {
    const result = await runDb(
      Effect.gen(function* () {
        yield* saveCloudSettings({
          ...defaultCloudSettings,
          pricePerHourRub: price,
        });
        const db = yield* Db;
        yield* db.insert(cloudServers).values({
          name: "sel-spend-today",
          state: "deleted",
          imageId: "img",
          flavorId: "flavor",
          createdAt: msk(2026, 5, 15, 13, 55),
          deletedAt: msk(2026, 5, 15, 14, 5),
        });
        return yield* adminCloudGet(msk(2026, 5, 15, 15, 0));
      }),
    );
    // 13:55–14:05 задевает 13-й и 14-й час → 2 ч × 97 ₽.
    expect(result.spend).toEqual({ todayRub: 194, monthRub: 194 });
  });

  it("a session still live, started yesterday, splits across today and the month", async () => {
    const result = await runDb(
      Effect.gen(function* () {
        yield* saveCloudSettings({
          ...defaultCloudSettings,
          pricePerHourRub: price,
        });
        const db = yield* Db;
        yield* db.insert(cloudServers).values({
          name: "sel-spend-live",
          state: "ready",
          imageId: "img",
          flavorId: "flavor",
          createdAt: msk(2026, 5, 14, 23, 30),
        });
        return yield* adminCloudGet(msk(2026, 5, 15, 1, 10));
      }),
    );
    // Сегодня — только 00:00–01:10 (2 ч, отрезок обрезан началом суток).
    // Месяц — весь отрезок 23:30–01:10, три часа (23-й, 0-й, 1-й).
    expect(result.spend).toEqual({ todayRub: 194, monthRub: 291 });
  });

  it("a session crossing a month boundary is billed only for the hour in the new month", async () => {
    const result = await runDb(
      Effect.gen(function* () {
        yield* saveCloudSettings({
          ...defaultCloudSettings,
          pricePerHourRub: price,
        });
        const db = yield* Db;
        yield* db.insert(cloudServers).values({
          name: "sel-spend-boundary",
          state: "deleted",
          imageId: "img",
          flavorId: "flavor",
          createdAt: msk(2026, 4, 31, 23, 30),
          deletedAt: msk(2026, 5, 1, 0, 20),
        });
        return yield* adminCloudGet(msk(2026, 5, 15, 12, 0));
      }),
    );
    // Месяц запроса — июнь; от отрезка в него попадает только 00:00–00:20 (1 ч).
    expect(result.spend).toEqual({ todayRub: 0, monthRub: price });
  });

  it("a deleted row hidden from the server list still counts in monthRub", async () => {
    const result = await runDb(
      Effect.gen(function* () {
        yield* saveCloudSettings({
          ...defaultCloudSettings,
          pricePerHourRub: price,
        });
        const db = yield* Db;
        yield* db.insert(cloudServers).values({
          name: "sel-spend-old",
          state: "deleted",
          imageId: "img",
          flavorId: "flavor",
          createdAt: msk(2026, 5, 7, 10, 0),
          deletedAt: msk(2026, 5, 7, 12, 0),
        });
        const view = yield* adminCloudGet(msk(2026, 5, 15, 12, 0));
        return { spend: view.spend, servers: view.servers };
      }),
    );
    // Удалённые строки список не показывает, но расход считает всю историю месяца.
    expect(result.spend).toEqual({ todayRub: 0, monthRub: 194 });
    expect(result.servers).toEqual([]);
  });
});
