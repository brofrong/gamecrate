// RPC `admin.logs.list`: вкладка «Логи» в админке (спека 2026-12-07
// «Логи в админке», задача 10) — читает `logs` через `queryLogs` (@cg/db,
// задача 2). По образцу cloud.test.ts.
import { describe, expect, it } from "bun:test";
import { Db, insertLogs, logs } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { AdminRpcs, type CurrentUserShape } from "@cg/rpc";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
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

const minutes = (n: number) => n * 60_000;
const BASE = new Date("2026-12-01T00:00:00Z");
const RANGE = {
  from: new Date("2026-01-01T00:00:00Z").toISOString(),
  to: new Date("2027-01-01T00:00:00Z").toISOString(),
};

describe("admin.logs.list", () => {
  it("player gets Forbidden on admin.logs.list", async () => {
    const result = await run(
      Effect.gen(function* () {
        auth.current = player;
        const rpc = yield* client;
        return yield* Effect.flip(rpc["admin.logs.list"]({ ...RANGE }));
      }),
    );
    expect(result._tag).toBe("Forbidden");
  });

  it("filters by session and minLevel Warn", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* insertLogs([
          {
            at: new Date(BASE.getTime()),
            source: "agent",
            level: "Info",
            message: "info line",
            sessionId: "s1",
          },
          {
            at: new Date(BASE.getTime() + minutes(1)),
            source: "agent",
            level: "Warn",
            message: "warn line",
            sessionId: "s1",
          },
          {
            at: new Date(BASE.getTime() + minutes(2)),
            source: "agent",
            level: "Error",
            message: "error line",
            sessionId: "s1",
          },
          {
            at: new Date(BASE.getTime() + minutes(3)),
            source: "agent",
            level: "Error",
            message: "other session error",
            sessionId: "s2",
          },
        ]);
        const rpc = yield* client;
        return yield* rpc["admin.logs.list"]({
          ...RANGE,
          sessionId: "s1",
          minLevel: "Warn",
        });
      }),
    );
    expect(result.lines.map((l) => l.message)).toEqual([
      "warn line",
      "error line",
    ]);
    expect(result.hasOlder).toBe(false);
  });

  it("cloudServer filter returns boot and agent lines of sel-xxxxxx", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* insertLogs([
          {
            at: new Date(BASE.getTime()),
            source: "boot",
            level: "Info",
            message: "boot output",
            cloudServer: "sel-xxxxxx",
          },
          {
            at: new Date(BASE.getTime() + minutes(1)),
            source: "agent",
            level: "Info",
            message: "agent on cloud worker",
            workerId: "sel-xxxxxx",
          },
          {
            at: new Date(BASE.getTime() + minutes(2)),
            source: "agent",
            level: "Info",
            message: "unrelated worker",
            workerId: "other-worker",
          },
        ]);
        const rpc = yield* client;
        return yield* rpc["admin.logs.list"]({
          ...RANGE,
          cloudServer: "sel-xxxxxx",
        });
      }),
    );
    expect(result.lines.map((l) => l.message)).toEqual([
      "boot output",
      "agent on cloud worker",
    ]);
  });

  it("paging older via before and new lines via afterId", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* insertLogs(
          Array.from({ length: 5 }, (_, i) => ({
            at: new Date(BASE.getTime() + minutes(i + 1)),
            source: "agent" as const,
            level: "Info" as const,
            message: `line ${i + 1}`,
          })),
        );
        const db = yield* Db;
        const rows = yield* db.select().from(logs).orderBy(logs.at);
        const lastId = rows[rows.length - 1]!.id;

        const rpc = yield* client;
        const page1 = yield* rpc["admin.logs.list"]({ ...RANGE, limit: 3 });
        const oldestOfPage1 = page1.lines[0]!;
        const page2 = yield* rpc["admin.logs.list"]({
          ...RANGE,
          limit: 3,
          before: { at: oldestOfPage1.at, id: oldestOfPage1.id },
        });

        yield* insertLogs([
          {
            at: new Date(BASE.getTime() + minutes(10)),
            source: "agent",
            level: "Info",
            message: "new line",
          },
        ]);
        const newer = yield* rpc["admin.logs.list"]({
          ...RANGE,
          afterId: lastId,
        });

        return { page1, page2, newer };
      }),
    );
    expect(result.page1.lines.map((l) => l.message)).toEqual([
      "line 3",
      "line 4",
      "line 5",
    ]);
    expect(result.page1.hasOlder).toBe(true);
    expect(result.page2.lines.map((l) => l.message)).toEqual([
      "line 1",
      "line 2",
    ]);
    expect(result.page2.hasOlder).toBe(false);
    expect(result.newer.lines.map((l) => l.message)).toEqual(["new line"]);
    expect(result.newer.hasOlder).toBe(false);
  });

  it("bad period returns an empty page, not an error", async () => {
    const result = await run(
      Effect.gen(function* () {
        const rpc = yield* client;
        const notIso = yield* rpc["admin.logs.list"]({
          from: "not-a-date",
          to: RANGE.to,
        });
        const inverted = yield* rpc["admin.logs.list"]({
          from: RANGE.to,
          to: RANGE.from,
        });
        return { notIso, inverted };
      }),
    );
    expect(result.notIso).toEqual({ lines: [], hasOlder: false });
    expect(result.inverted).toEqual({ lines: [], hasOlder: false });
  });
});
