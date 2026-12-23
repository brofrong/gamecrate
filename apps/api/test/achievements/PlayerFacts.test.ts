import { describe, expect, it } from "bun:test";
import { achievementFacts, Db, user, userGames } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { EGS_APP_ID_MIN, type StorePrice } from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import * as PlayerFacts from "../../src/achievements/PlayerFacts";
import type { StoreItem } from "../../src/steam/SteamChartsApi";
import { seedGames, seedSession, seedUser, START } from "./seed";

const run = <A, E>(effect: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(effect.pipe(Effect.provide(DbTest)));

const NOW = new Date("2026-12-26T12:00:00Z");

const saved = Db.use((db) =>
  db
    .select({
      userId: achievementFacts.userId,
      kind: achievementFacts.kind,
      item: achievementFacts.item,
    })
    .from(achievementFacts),
).pipe(
  Effect.map((rows) =>
    rows
      .map(({ userId, kind, item }) => `${userId} ${kind} ${item}`)
      .toSorted(),
  ),
);

const report = (over: Partial<PlayerFacts.PlayReport> = {}) => ({
  sessionId: "s",
  deviceId: "device-1",
  with: "phone" as const,
  timeZone: "Europe/Moscow",
  ...over,
});

const seed = (state: "playing" | "idle_warning" | "queued" | "ended") =>
  Effect.gen(function* () {
    yield* seedUser("u1");
    yield* seedUser("u2");
    yield* seedSession({
      id: "s",
      userId: "u1",
      appId: 1,
      state,
      createdAt: START,
    });
  });

describe("с чего играют", () => {
  it("устройство, чем играют и пояс — от хозяина идущей игры, повтор ничего не добавляет", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seed("playing");
        yield* PlayerFacts.playing("u1", report(), NOW);
        yield* PlayerFacts.playing("u1", report(), NOW);
        yield* PlayerFacts.playing("u1", report({ with: "gamepad" }), NOW);
        return yield* saved;
      }),
    );
    expect(facts).toEqual([
      "u1 play-device s:device-1",
      "u1 play-zone Europe/Moscow",
      "u1 played-with gamepad",
      "u1 played-with phone",
    ]);
  });

  it("нажатие на геймпаде — не минута: ни устройства, ни пояса", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seed("playing");
        yield* PlayerFacts.playing("u1", report({ with: "gamepad" }), NOW);
        return yield* saved;
      }),
    );
    expect(facts).toEqual(["u1 played-with gamepad"]);
  });

  it("поясов не больше двадцати: их тоже называет клиент", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seed("playing");
        yield* Effect.forEach(
          Intl.supportedValuesOf("timeZone").slice(0, 25),
          (timeZone) => PlayerFacts.playing("u1", report({ timeZone }), NOW),
        );
        return yield* saved;
      }),
    );
    expect(facts.filter((fact) => fact.includes("play-zone"))).toHaveLength(20);
  });

  it("чужая, законченная и ещё не начатая игра — ничего", async () => {
    for (const [state, userId] of [
      ["playing", "u2"],
      ["ended", "u1"],
      ["queued", "u1"],
    ] as const)
      expect(
        await run(
          Effect.gen(function* () {
            yield* seed(state);
            yield* PlayerFacts.playing(userId, report(), NOW);
            return yield* saved;
          }),
        ),
      ).toEqual([]);
  });

  it("кривой пояс и неизвестное устройство пропускаем, остальное пишем", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seed("idle_warning");
        yield* PlayerFacts.playing(
          "u1",
          report({ deviceId: null, timeZone: "Луна/Кратер" }),
          NOW,
        );
        return yield* saved;
      }),
    );
    expect(facts).toEqual(["u1 played-with phone"]);
  });

  it("больше десяти устройств за одну игру не запоминаем", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seed("playing");
        yield* Effect.forEach(Array.from({ length: 12 }), (_, index) =>
          PlayerFacts.playing(
            "u1",
            report({ deviceId: `device-${index}` }),
            NOW,
          ),
        );
        return yield* saved;
      }),
    );
    expect(facts.filter((fact) => fact.includes("play-device"))).toHaveLength(
      10,
    );
  });
});

describe("нажал цену", () => {
  const item = (price: StorePrice | null): StoreItem => ({
    name: "Игра",
    releasedAt: null,
    listable: true,
    store: {
      capsuleUrl: null,
      headerUrl: null,
      heroUrl: null,
      shortDescription: "",
      price,
      reviewPercent: null,
      clip: null,
    },
  });
  const paid = {
    _tag: "Paid",
    text: "100 ₽",
    fullText: null,
    discountPercent: 0,
  } as const;
  const items = new Map([
    [1, item(paid)],
    [2, item({ _tag: "Free" })],
    [3, item(null)],
    [EGS_APP_ID_MIN, item(paid)],
  ]);
  const press = (
    appId: number,
    account: Partial<typeof user.$inferInsert> = {},
    owned: ReadonlyArray<number> = [],
  ) =>
    run(
      Effect.gen(function* () {
        yield* seedUser("u1", "765");
        yield* seedGames(1, 2, 3);
        const db = yield* Db;
        yield* db
          .update(user)
          .set({ librarySyncedAt: START, libraryPrivate: false, ...account })
          .where(eq(user.id, "u1"));
        if (owned.length > 0)
          yield* db.insert(userGames).values(
            owned.map((id) => ({
              userId: "u1",
              appId: id,
              playtimeMinutes: 0,
            })),
          );
        yield* PlayerFacts.wanted("u1", appId, items, NOW);
        return yield* saved;
      }),
    );

  it("платная игра, которой нет в открытой библиотеке", async () => {
    expect(await press(1)).toEqual(["u1 wanted 1"]);
  });

  it("бесплатная, без цены, не из списков, уже своя — нет", async () => {
    expect(await press(2)).toEqual([]);
    expect(await press(3)).toEqual([]);
    expect(await press(9)).toEqual([]);
    expect(await press(1, {}, [1])).toEqual([]);
  });

  it("библиотеки не видно: откроется потом, и старая покупка сошла бы за новую", async () => {
    expect(await press(1, { steamId: null })).toEqual([]);
    expect(await press(1, { libraryPrivate: true })).toEqual([]);
    expect(await press(1, { librarySyncedAt: null })).toEqual([]);
  });
});
