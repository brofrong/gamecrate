// Каталог Epic Games Store, выдача appId и настройки магазина.
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { Effect, Exit } from "effect";
import {
  Db,
  egsGameOf,
  egsGames,
  egsGamesByName,
  egsNotRunnable,
  epicAccounts,
  games,
  loadEgsSettings,
  replaceUserEgsGames,
  saveEgsSettings,
  upsertEgsGames,
  user,
  userGames,
} from "../src/index";
import { DbTest } from "./testDb";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const insertUser = (db: Db["Service"], id: string) =>
  db.insert(user).values({
    id,
    name: "n",
    email: `${id}@steam.invalid`,
    emailVerified: false,
  });

/** Привязка Epic пользователя — без неё `replaceUserEgsGames` ничего не пишет. */
const insertEpicAccount = (
  db: Db["Service"],
  userId: string,
  accountId: string,
) =>
  db.insert(epicAccounts).values({
    userId,
    accountId,
    displayName: "Player",
    sealed: "irrelevant",
    refreshExpiresAt: new Date("2099-01-01T00:00:00Z"),
    syncRequestedAt: new Date("2026-01-01T00:00:00Z"),
  });

const oneEgsGame = (now: Date) =>
  upsertEgsGames(
    [
      {
        appName: "A-game",
        namespace: "ns",
        catalogItemId: "ci-a",
        buildVersion: "1",
      },
    ],
    now,
  ).pipe(Effect.map((upserted) => upserted.get("A-game")!));

describe("upsertEgsGames", () => {
  it("first upsert assigns ids from 1_800_000_000 and keeps them on the next upsert", () =>
    run(
      Effect.gen(function* () {
        const now = new Date();
        const first = yield* upsertEgsGames(
          [
            {
              appName: "Fortnite",
              namespace: "fn",
              catalogItemId: "ci-fn",
              buildVersion: "1.0",
            },
          ],
          now,
        );
        expect(first.get("Fortnite")).toBe(1_800_000_000);

        const second = yield* upsertEgsGames(
          [
            {
              appName: "Fortnite",
              namespace: "fn",
              catalogItemId: "ci-fn",
              buildVersion: "1.1",
            },
          ],
          now,
        );
        expect(second.get("Fortnite")).toBe(1_800_000_000);
      }),
    ));

  it("concurrent upserts of the same appName give one appId", () =>
    run(
      Effect.gen(function* () {
        const now = new Date();
        const entry = {
          appName: "Hazelnut",
          namespace: "hz",
          catalogItemId: "ci-hz",
          buildVersion: "1.0",
        };
        const [a, b] = yield* Effect.all(
          [upsertEgsGames([entry], now), upsertEgsGames([entry], now)],
          { concurrency: 2 },
        );
        expect(a.get("Hazelnut")).toBe(b.get("Hazelnut")!);

        const db = yield* Db;
        const rows = yield* db
          .select()
          .from(egsGames)
          .where(eq(egsGames.appName, "Hazelnut"));
        expect(rows).toHaveLength(1);
      }),
    ));

  it("upsert without catalog keeps title and updates buildVersion", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const now = new Date();
        const withCatalog = {
          appName: "Rocket League",
          namespace: "rl",
          catalogItemId: "ci-rl",
          buildVersion: "1.0",
          catalog: {
            title: "Rocket League®",
            description: "Арена на машинках",
            developer: "Psyonix",
            coverUrl: "https://example.invalid/cover.jpg",
            heroUrl: "https://example.invalid/hero.jpg",
            thirdParty: null,
          },
        };
        const first = yield* upsertEgsGames([withCatalog], now);
        const appId = first.get("Rocket League")!;

        const later = new Date(now.getTime() + 1000);
        yield* upsertEgsGames(
          [
            {
              appName: "Rocket League",
              namespace: "rl",
              catalogItemId: "ci-rl",
              buildVersion: "2.0",
            },
          ],
          later,
        );

        const row = yield* egsGameOf(appId);
        expect(row?.title).toBe("Rocket League®");
        expect(row?.buildVersion).toBe("2.0");
        expect(row?.catalogFetchedAt?.getTime()).toBe(now.getTime());

        const [game] = yield* db
          .select()
          .from(games)
          .where(eq(games.appId, appId));
        expect(game?.name).toBe("Rocket League®");

        const byName = yield* egsGamesByName(["Rocket League", "missing"]);
        expect(byName).toHaveLength(1);
        expect(byName[0]?.appId).toBe(appId);
      }),
    ));
});

describe("replaceUserEgsGames", () => {
  it("keeps Steam rows", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, "u-egs-1");
        yield* insertEpicAccount(db, "u-egs-1", "epic-1");
        yield* db.insert(games).values({ appId: 620, name: "Portal 2" });
        yield* db
          .insert(userGames)
          .values({ userId: "u-egs-1", appId: 620, playtimeMinutes: 42 });

        const now = new Date();
        const upserted = yield* upsertEgsGames(
          [
            {
              appName: "A-game",
              namespace: "ns",
              catalogItemId: "ci-a",
              buildVersion: "1",
            },
            {
              appName: "B-game",
              namespace: "ns",
              catalogItemId: "ci-b",
              buildVersion: "1",
            },
          ],
          now,
        );
        const appIdA = upserted.get("A-game")!;
        const appIdB = upserted.get("B-game")!;

        yield* replaceUserEgsGames("u-egs-1", "epic-1", [appIdA, appIdB], now);
        yield* replaceUserEgsGames("u-egs-1", "epic-1", [appIdA], now);

        const rows = yield* db
          .select({ appId: userGames.appId })
          .from(userGames)
          .where(eq(userGames.userId, "u-egs-1"));
        expect(new Set(rows.map((row) => row.appId))).toEqual(
          new Set([620, appIdA]),
        );
      }),
    ));

  it("marks the account synced in the same write", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, "u-egs-2");
        yield* insertEpicAccount(db, "u-egs-2", "epic-2");
        const now = new Date("2026-12-08T00:00:00Z");
        const appId = yield* oneEgsGame(now);

        expect(
          yield* replaceUserEgsGames("u-egs-2", "epic-2", [appId], now),
        ).toBe(true);
        const [account] = yield* db
          .select()
          .from(epicAccounts)
          .where(eq(epicAccounts.userId, "u-egs-2"));
        expect(account?.syncedAt?.toISOString()).toBe(now.toISOString());
        expect(account?.syncRequestedAt).toBeNull();
      }),
    ));

  it("writes nothing without the Epic link (unlinked during sync)", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, "u-egs-3");
        const now = new Date();
        const appId = yield* oneEgsGame(now);

        expect(
          yield* replaceUserEgsGames("u-egs-3", "epic-3", [appId], now),
        ).toBe(false);
        const rows = yield* db
          .select()
          .from(userGames)
          .where(eq(userGames.userId, "u-egs-3"));
        expect(rows).toEqual([]);
      }),
    ));

  it("writes nothing and does not mark synced when the accountId changed", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, "u-egs-4");
        yield* insertEpicAccount(db, "u-egs-4", "epic-new");
        const now = new Date();
        const appId = yield* oneEgsGame(now);

        expect(
          yield* replaceUserEgsGames("u-egs-4", "epic-old", [appId], now),
        ).toBe(false);
        const rows = yield* db
          .select()
          .from(userGames)
          .where(eq(userGames.userId, "u-egs-4"));
        expect(rows).toEqual([]);
        const [account] = yield* db
          .select()
          .from(epicAccounts)
          .where(eq(epicAccounts.userId, "u-egs-4"));
        expect(account?.syncedAt).toBeNull();
      }),
    ));
});

describe("egs_games", () => {
  it("rejects appId outside the range", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(games).values({ appId: 5, name: "Слишком низко" });

        const result = yield* db
          .insert(egsGames)
          .values({
            appId: 5,
            appName: "too-low",
            namespace: "ns",
            catalogItemId: "ci",
            title: "Слишком низко",
          })
          .pipe(Effect.exit);

        expect(Exit.isFailure(result)).toBe(true);
      }),
    ));
});

describe("egs settings", () => {
  it("default disabled, save and load round trip", () =>
    run(
      Effect.gen(function* () {
        const loaded = yield* loadEgsSettings;
        expect(loaded).toEqual({ enabled: false });

        const saved = yield* saveEgsSettings({ enabled: true });
        expect(saved).toEqual({ enabled: true });

        const reloaded = yield* loadEgsSettings;
        expect(reloaded).toEqual({ enabled: true });
      }),
    ));
});

describe("egsNotRunnable", () => {
  it("blockedReason wins over thirdParty, thirdParty wins over null", () => {
    expect(egsNotRunnable({ blockedReason: "скрыта", thirdParty: "EA" })).toBe(
      "скрыта",
    );
    expect(egsNotRunnable({ blockedReason: null, thirdParty: "EA" })).toBe(
      "Эта игра не запускается в GameCrate",
    );
    expect(
      egsNotRunnable({ blockedReason: null, thirdParty: null }),
    ).toBeNull();
  });
});
