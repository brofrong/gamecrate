// Группа `epic.*` (привязка и статус аккаунта Epic Games, план «Epic Games
// Store», задача 12): выключенный магазин, повторная попытка привязки,
// опрос протухшей попытки, отмена, отвязка (перенос `sealed` в
// `epic_revocations`, удаление EGS-строк библиотеки, Steam-строки остаются)
// и ручная синхронизация кнопкой «Обновить» (кулдаун 60 с).
import { describe, expect, it } from "bun:test";
import {
  Db,
  epicAccounts,
  epicLogins,
  epicRevocations,
  games,
  saveEgsSettings,
  user,
  userGames,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type CurrentUserShape,
  EGS_APP_ID_MIN,
  EpicRpcs,
  epicLoginRetryReason,
} from "@cg/rpc";
import { desc, eq } from "drizzle-orm";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { EpicRpcHandlers } from "../../src/epic/rpc";

const player = (id: string): CurrentUserShape => ({
  id,
  name: id,
  image: null,
  role: "player",
  steamId: null,
  email: null,
  emailVerified: false,
});

const fakeAuth = (current: CurrentUserShape) =>
  Layer.succeed(BetterAuth, {
    handler: async () => new Response(""),
    currentUser: () => Effect.succeed(Option.some(current)),
  });

const epicEnv = (current: CurrentUserShape) =>
  Layer.mergeAll(EpicRpcHandlers, RpcMiddlewares).pipe(
    Layer.provide(fakeAuth(current)),
    Layer.provideMerge(DbTest),
  );

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    Layer.Success<ReturnType<typeof epicEnv>> | Scope.Scope
  >,
  current: CurrentUserShape,
) =>
  Effect.runPromise(
    effect.pipe(Effect.scoped, Effect.provide(epicEnv(current))),
  );

const client = RpcTest.makeClient(EpicRpcs);

const insertUser = (u: CurrentUserShape) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(user)
      .values({ id: u.id, name: u.name, email: `${u.id}@example.test` })
      .onConflictDoNothing();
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
      sealed: "sealed-value",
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

const epicLoginRows = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(epicLogins)
      .where(eq(epicLogins.userId, userId))
      .orderBy(desc(epicLogins.createdAt));
  });

const epicRevocationRow = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(epicRevocations)
      .where(eq(epicRevocations.userId, userId));
    return row;
  });

const seedOwnedGame = (userId: string, appId: number, name = `game-${appId}`) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(games).values({ appId, name }).onConflictDoNothing();
    yield* db.insert(userGames).values({ userId, appId });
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

describe("epic.linkStart", () => {
  it("disabled store returns EpicDisabled", async () => {
    const u = player("u-epic-disabled");
    const failure = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        // Магазин не включали — выключен по умолчанию.
        return yield* Effect.flip((yield* client)["epic.linkStart"]());
      }),
      u,
    );
    expect(failure._tag).toBe("EpicDisabled");
  });

  it("second linkStart cancels the first; one active attempt", async () => {
    const u = player("u-epic-restart");
    const rows = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* saveEgsSettings({ enabled: true });
        const rpc = yield* client;
        yield* rpc["epic.linkStart"]();
        yield* rpc["epic.linkStart"]();
        return yield* epicLoginRows(u.id);
      }),
      u,
    );
    expect(rows.length).toBe(2);
    const active = rows.filter(
      (row) => row.state === "pending" || row.state === "waiting",
    );
    expect(active.length).toBe(1);
    expect(rows.filter((row) => row.state === "cancelled").length).toBe(1);
  });
});

describe("epic.linkStatus", () => {
  it("no attempts yet returns EpicLoginNotFound", async () => {
    const u = player("u-epic-nostatus");
    const failure = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        return yield* Effect.flip((yield* client)["epic.linkStatus"]());
      }),
      u,
    );
    expect(failure._tag).toBe("EpicLoginNotFound");
  });

  it("pending older than 60 s shows failed with epicLoginRetryReason", async () => {
    const u = player("u-epic-stale");
    const view = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        const db = yield* Db;
        yield* db.insert(epicLogins).values({
          userId: u.id,
          state: "pending",
          createdAt: new Date(Date.now() - 61_000),
        });
        return yield* (yield* client)["epic.linkStatus"]();
      }),
      u,
    );
    expect(view).toEqual({
      status: "failed",
      userCode: null,
      verifyUrl: null,
      expiresAt: null,
      reason: epicLoginRetryReason,
    });
  });

  it("pending older than 60 s is updated to failed in the row itself, not only in the returned view (M1, \"fix round 1\")", async () => {
    const u = player("u-epic-stale-db");
    const row = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        const db = yield* Db;
        yield* db.insert(epicLogins).values({
          userId: u.id,
          state: "pending",
          createdAt: new Date(Date.now() - 61_000),
        });
        yield* (yield* client)["epic.linkStatus"]();
        const [dbRow] = yield* epicLoginRows(u.id);
        return dbRow;
      }),
      u,
    );
    expect(row?.state).toBe("failed");
    expect(row?.reason).toBe(epicLoginRetryReason);
  });
});

describe("epic.linkCancel", () => {
  it("cancels the active attempt", async () => {
    const u = player("u-epic-cancel");
    const rows = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* saveEgsSettings({ enabled: true });
        const rpc = yield* client;
        yield* rpc["epic.linkStart"]();
        yield* rpc["epic.linkCancel"]();
        return yield* epicLoginRows(u.id);
      }),
      u,
    );
    expect(rows.length).toBe(1);
    expect(rows[0]?.state).toBe("cancelled");
  });

  it("works even when the store is disabled", async () => {
    const u = player("u-epic-cancel-disabled");
    const rows = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        const db = yield* Db;
        // Магазин выключен — linkStart отказал бы EpicDisabled, поэтому
        // активную попытку заводим прямо в БД (M7, «fix round 1»): проверяем,
        // что linkCancel всё равно её отменяет, а не просто не падает.
        yield* db.insert(epicLogins).values({ userId: u.id, state: "pending" });
        yield* (yield* client)["epic.linkCancel"]();
        return yield* epicLoginRows(u.id);
      }),
      u,
    );
    expect(rows.length).toBe(1);
    expect(rows[0]?.state).toBe("cancelled");
  });
});

describe("epic.unlink", () => {
  it("moves sealed to revocations, drops account and EGS rows, keeps Steam rows", async () => {
    const u = player("u-epic-unlink");
    const egsAppId = EGS_APP_ID_MIN + 100;
    const steamAppId = 440;
    const result = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* seedEpicAccount(u.id, { sealed: "top-secret-sealed-value" });
        yield* seedOwnedGame(u.id, egsAppId, "EGS Game");
        yield* seedOwnedGame(u.id, steamAppId, "Steam Game");
        yield* (yield* client)["epic.unlink"]();
        return {
          account: yield* epicAccountRow(u.id),
          revocation: yield* epicRevocationRow(u.id),
          owns: yield* userOwns(u.id),
        };
      }),
      u,
    );
    expect(result.account).toBeUndefined();
    expect(result.revocation?.sealed).toBe("top-secret-sealed-value");
    expect(result.revocation?.accountId).toBe(`epic-${u.id}`);
    expect(result.owns).toEqual([steamAppId]);
  });

  it("is a no-op (not an error) when there is no account to unlink", async () => {
    const u = player("u-epic-unlink-none");
    const account = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* (yield* client)["epic.unlink"]();
        return yield* epicAccountRow(u.id);
      }),
      u,
    );
    expect(account).toBeUndefined();
  });

  it("works even when the store is disabled (switch off, M7, \"fix round 1\")", async () => {
    const u = player("u-epic-unlink-disabled");
    const account = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        // saveEgsSettings не вызывали — магазин выключен. unlink не смотрит
        // на settings.enabled вовсе и должен отработать как обычно.
        yield* seedEpicAccount(u.id);
        yield* (yield* client)["epic.unlink"]();
        return yield* epicAccountRow(u.id);
      }),
      u,
    );
    expect(account).toBeUndefined();
  });

  it("cancels an active login attempt of the same user (M2/M3, \"fix round 1\")", async () => {
    const u = player("u-epic-unlink-cancels-login");
    const rows = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* saveEgsSettings({ enabled: true });
        const rpc = yield* client;
        yield* rpc["epic.linkStart"]();
        yield* rpc["epic.unlink"]();
        return yield* epicLoginRows(u.id);
      }),
      u,
    );
    expect(rows.length).toBe(1);
    expect(rows[0]?.state).toBe("cancelled");
  });
});

describe("epic.refresh", () => {
  it("disabled store returns EpicDisabled", async () => {
    const u = player("u-epic-refresh-disabled");
    const failure = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* seedEpicAccount(u.id);
        return yield* Effect.flip((yield* client)["epic.refresh"]());
      }),
      u,
    );
    expect(failure._tag).toBe("EpicDisabled");
  });

  it("no linked account returns EpicNotLinked", async () => {
    const u = player("u-epic-refresh-notlinked");
    const failure = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* saveEgsSettings({ enabled: true });
        return yield* Effect.flip((yield* client)["epic.refresh"]());
      }),
      u,
    );
    expect(failure._tag).toBe("EpicNotLinked");
  });

  it("refresh within 60 s of sync does not request again", async () => {
    const u = player("u-epic-refresh-cooldown");
    const row = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(u.id, {
          syncedAt: new Date(Date.now() - 30_000),
        });
        yield* (yield* client)["epic.refresh"]();
        return yield* epicAccountRow(u.id);
      }),
      u,
    );
    expect(row?.syncRequestedAt).toBeNull();
  });

  it("refresh after the cooldown requests a sync, and calling it again does not move syncRequestedAt (M7, \"fix round 1\")", async () => {
    const u = player("u-epic-refresh-stale");
    const result = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(u.id, {
          syncedAt: new Date(Date.now() - 61_000),
        });
        const rpc = yield* client;
        yield* rpc["epic.refresh"]();
        const first = yield* epicAccountRow(u.id);
        // Второй клик по «Обновить» не должен переставить syncRequestedAt —
        // запрос уже стоит, isNull(syncRequestedAt) в requestRefresh не даст
        // второй раз сдвинуть время (M7, «fix round 1»).
        yield* rpc["epic.refresh"]();
        const second = yield* epicAccountRow(u.id);
        return { first, second };
      }),
      u,
    );
    expect(result.first?.syncRequestedAt).not.toBeNull();
    expect(result.second?.syncRequestedAt).toEqual(result.first?.syncRequestedAt);
  });

  it("relink account returns EpicNotLinked and does not request a sync (M5, \"fix round 1\")", async () => {
    const u = player("u-epic-refresh-relink");
    const result = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(u.id, {
          state: "relink",
          syncedAt: new Date(Date.now() - 61_000),
        });
        const failure = yield* Effect.flip((yield* client)["epic.refresh"]());
        const account = yield* epicAccountRow(u.id);
        return { failure, account };
      }),
      u,
    );
    expect(result.failure._tag).toBe("EpicNotLinked");
    expect(result.account?.syncRequestedAt).toBeNull();
  });
});

describe("epic.status", () => {
  it("disabled store, no account", async () => {
    const u = player("u-epic-status-off");
    const status = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        return yield* (yield* client)["epic.status"]();
      }),
      u,
    );
    expect(status).toEqual({ enabled: false, account: null });
  });

  it("linked account shape (state 'ok')", async () => {
    const u = player("u-epic-status-ok");
    const status = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(u.id, {
          displayName: "EpicPlayer",
          syncedAt: new Date("2026-01-01T00:00:00Z"),
        });
        return yield* (yield* client)["epic.status"]();
      }),
      u,
    );
    expect(status).toEqual({
      enabled: true,
      account: {
        displayName: "EpicPlayer",
        state: "ok",
        syncedAt: "2026-01-01T00:00:00.000Z",
        syncing: false,
      },
    });
  });

  it("relink account shape, syncing in progress", async () => {
    const u = player("u-epic-status-relink");
    const status = await run(
      Effect.gen(function* () {
        yield* insertUser(u);
        yield* saveEgsSettings({ enabled: true });
        yield* seedEpicAccount(u.id, {
          displayName: "EpicPlayer2",
          state: "relink",
          syncedAt: null,
          syncRequestedAt: new Date(),
        });
        return yield* (yield* client)["epic.status"]();
      }),
      u,
    );
    expect(status.account).toMatchObject({
      displayName: "EpicPlayer2",
      state: "relink",
      syncedAt: null,
      syncing: true,
    });
  });
});
