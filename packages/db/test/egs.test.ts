// Каталог Epic Games Store, выдача appId и настройки магазина (план «Epic
// Games Store», 2026-12-07, задача 2).
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { Effect, Exit } from "effect";
import {
  Db,
  egsGameOf,
  egsGames,
  egsGamesByName,
  egsNotRunnable,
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

        yield* replaceUserEgsGames("u-egs-1", [appIdA, appIdB], now);
        yield* replaceUserEgsGames("u-egs-1", [appIdA], now);

        const rows = yield* db
          .select({ appId: userGames.appId })
          .from(userGames)
          .where(eq(userGames.userId, "u-egs-1"));
        expect(new Set(rows.map((row) => row.appId))).toEqual(
          new Set([620, appIdA]),
        );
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
    expect(
      egsNotRunnable({ blockedReason: "скрыта", thirdParty: "EA" }),
    ).toBe("скрыта");
    expect(egsNotRunnable({ blockedReason: null, thirdParty: "EA" })).toBe(
      "Эта игра не запускается в GameCrate",
    );
    expect(egsNotRunnable({ blockedReason: null, thirdParty: null })).toBeNull();
  });
});
