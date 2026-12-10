// RPC `admin.cloud.*`: блок «Облако Selectel» в админке (план
// «Автомасштабирование», Task 8) — настройки/статус/список серверов/расход
// читает и пишет только через БД (к Selectel сам не обращается, это дело
// оркестратора). По образцу regions.test.ts/workers.test.ts.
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
import { adminCloudGet } from "../../src/admin/cloud";
import { AdminRpcHandlers } from "../../src/admin/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { OwnGameCatalog } from "../../src/library/OwnGameCatalog";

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

/** Момент МСК (UTC+3, без перехода на летнее время) как `Date` в UTC. */
const msk = (
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
): Date => new Date(Date.UTC(year, monthIndex, day, hour, minute) - 3 * 60 * 60 * 1000);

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

  it("a deleted row older than the 7-day server-list window still counts in monthRub", async () => {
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
    // 8 дней до `now` — вне окна списка (7 дней), список её не покажет, но
    // расход считает всю историю месяца, а не только список.
    expect(result.spend).toEqual({ todayRub: 0, monthRub: 194 });
    expect(result.servers).toEqual([]);
  });
});
