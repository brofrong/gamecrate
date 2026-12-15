import { describe, expect, it } from "bun:test";
import { Effect, Exit } from "effect";
import { Db, games, nextOwnAppId, ownGames } from "../src/index";
import { DbTest, seedOwnGame } from "./testDb";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const APP_ID = 1900000001;

describe("own_games", () => {
  it("own_games rejects appId below the range", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(games).values({ appId: 570, name: "Dota 2" });

        const result = yield* db
          .insert(ownGames)
          .values({ appId: 570, slug: "dota", version: "1" })
          .pipe(Effect.exit);

        expect(Exit.isFailure(result)).toBe(true);
      }),
    ));

  it("new own game gets an empty card", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(games).values({ appId: APP_ID, name: "Test Game" });
        yield* db.insert(ownGames).values({ appId: APP_ID, slug: "new" });

        const [row] = yield* db.select().from(ownGames);
        expect(row).toMatchObject({
          version: null,
          description: "",
          controls: [],
          source: null,
          cover: null,
          header: null,
          hero: null,
          screenshots: [],
          deletingAt: null,
        });
      }),
    ));
});

describe("nextOwnAppId", () => {
  it("starts at the own range on an empty catalog", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        // Steam и EGS лежат ниже диапазона своих игр и на выдачу не влияют.
        yield* db.insert(games).values([
          { appId: 570, name: "Dota 2" },
          { appId: 1800000005, name: "Epic" },
        ]);
        expect(yield* nextOwnAppId()).toBe(1900000000);
      }),
    ));

  it("takes max + 1 after SoH", () =>
    run(
      Effect.gen(function* () {
        yield* seedOwnGame({ appId: 1900000001, slug: "soh", name: "SoH" });
        expect(yield* nextOwnAppId()).toBe(1900000002);
        expect(yield* seedOwnGame({ slug: "next", name: "Next" })).toBe(
          1900000002,
        );
      }),
    ));
});
