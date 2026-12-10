import { describe, expect, it } from "bun:test";
import { Db, egsGames, epicAccounts, games, user, userGames } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { eq } from "drizzle-orm";
import { Effect, Layer, Redacted, type Scope } from "effect";
import {
  EpicClient,
  type EpicAsset,
  type EpicCatalogItem,
} from "../../src/epic/EpicClient";
import {
  classifyCatalogItem,
  pickImages,
  syncLibrary,
} from "../../src/epic/EpicLibrary";
import { EpicTokens } from "../../src/epic/EpicTokens";
import { makeFakeEpicClient } from "./fakeEpicClient";

type Env = Db | EpicTokens | EpicClient | Scope.Scope;

const USER_ID = "u1";
const ACCESS_TOKEN = "access-u1";

const run = <A, E>(
  body: Effect.Effect<A, E, Env>,
  clientLayer: Layer.Layer<EpicClient>,
  tokensLayer: Layer.Layer<EpicTokens> = EpicTokens.fake({
    [USER_ID]: ACCESS_TOKEN,
  }),
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seedUser(USER_ID);
        // Синхронизация пишет библиотеку, только пока привязка жива (её строка
        // `epic_accounts` с тем же `accountId`) — у каждого теста она есть.
        yield* seedEpicAccount(USER_ID);
        return yield* body;
      }),
    ).pipe(Effect.provide(Layer.mergeAll(tokensLayer, clientLayer, DbTest))),
  );

const seedUser = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(user).values({
      id,
      name: id,
      email: `${id}@example.invalid`,
      emailVerified: true,
    });
  });

/** Строка каталога EGS (`egs_games`); заводит также `games`, на которую ссылается `appId`. */
const seedEgsGame = (
  appId: number,
  overrides: Partial<typeof egsGames.$inferInsert> = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(games)
      .values({ appId, name: overrides.title ?? `game-${appId}` });
    yield* db.insert(egsGames).values({
      appId,
      appName: `app-${appId}`,
      namespace: `ns-${appId}`,
      catalogItemId: `cat-${appId}`,
      title: `game-${appId}`,
      buildVersion: "1",
      ...overrides,
    });
  });

/** Строка Steam (вне диапазона EGS) в библиотеке пользователя, которую синхронизация EGS не должна трогать. */
const seedSteamOwnership = (userId: string, appId: number) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(games).values({ appId, name: `steam-${appId}` });
    yield* db.insert(userGames).values({ userId, appId });
  });

const userOwns = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ appId: userGames.appId })
      .from(userGames)
      .where(eq(userGames.userId, userId));
    return rows.map((row) => row.appId).sort((a, b) => a - b);
  });

const egsGameOf = (appId: number) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(egsGames)
      .where(eq(egsGames.appId, appId));
    return row;
  });

const seedEpicAccount = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(epicAccounts).values({
      userId,
      accountId: `epic-acc-${userId}`,
      displayName: "Player",
      sealed: "irrelevant-for-this-test",
      refreshExpiresAt: new Date("2099-01-01T00:00:00Z"),
      state: "ok",
      syncRequestedAt: new Date("2026-01-01T00:00:00Z"),
    });
  });

const epicAccountOf = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(epicAccounts)
      .where(eq(epicAccounts.userId, userId));
    return row;
  });

/** Ассет Epic минимального вида, достаточного для `syncLibrary`. */
const asset = (overrides: Partial<EpicAsset> = {}): EpicAsset => ({
  appName: "game-1",
  namespace: "ns-1",
  catalogItemId: "cat-1",
  buildVersion: "1",
  ...overrides,
});

/** Карточка каталога Epic минимального вида, достаточного для `classifyCatalogItem`/`syncLibrary`. */
const catalogItem = (
  overrides: Partial<EpicCatalogItem> = {},
): EpicCatalogItem => ({
  id: "cat-1",
  title: "Game One",
  description: null,
  developer: null,
  keyImages: [],
  categories: ["games"],
  mainGameItemId: null,
  thirdParty: null,
  ...overrides,
});

const NOW = new Date("2026-12-08T00:00:00Z");

describe("classifyCatalogItem", () => {
  it("DLC, ue namespace and items without games/applications are skipped", () => {
    expect(
      classifyCatalogItem(asset({ namespace: "ue" }), catalogItem()),
    ).toEqual({ kind: "skip" });
    expect(classifyCatalogItem(asset(), undefined)).toEqual({ kind: "skip" });
    expect(
      classifyCatalogItem(
        asset(),
        catalogItem({ mainGameItemId: "base-game" }),
      ),
    ).toEqual({ kind: "skip" });
    expect(
      classifyCatalogItem(asset(), catalogItem({ categories: ["music"] })),
    ).toEqual({ kind: "skip" });
    const applicationItem = catalogItem({ categories: ["applications"] });
    expect(classifyCatalogItem(asset(), applicationItem)).toEqual({
      kind: "game",
      thirdParty: null,
      item: applicationItem,
    });
  });

  it("ThirdPartyManagedApp is stored as thirdParty", () => {
    const thirdPartyItem = catalogItem({ thirdParty: "EpicLauncher" });
    expect(classifyCatalogItem(asset(), thirdPartyItem)).toEqual({
      kind: "game",
      thirdParty: "EpicLauncher",
      item: thirdPartyItem,
    });
  });
});

describe("pickImages", () => {
  it("images prefer DieselGameBoxTall and DieselGameBox", () => {
    expect(
      pickImages([
        { type: "OfferImageTall", url: "tall-fallback" },
        { type: "DieselGameBoxTall", url: "tall-preferred" },
        { type: "OfferImageWide", url: "wide-fallback" },
        { type: "DieselGameBox", url: "wide-preferred" },
        { type: "DieselStoreFrontWide", url: "wide-last-resort" },
      ]),
    ).toEqual({ coverUrl: "tall-preferred", heroUrl: "wide-preferred" });

    expect(
      pickImages([{ type: "OfferImageTall", url: "tall-fallback" }]),
    ).toEqual({
      coverUrl: "tall-fallback",
      heroUrl: null,
    });

    expect(
      pickImages([{ type: "DieselStoreFrontWide", url: "wide-last-resort" }]),
    ).toEqual({
      coverUrl: null,
      heroUrl: "wide-last-resort",
    });

    expect(pickImages([])).toEqual({ coverUrl: null, heroUrl: null });
  });
});

describe("syncLibrary", () => {
  it("appIds are stable across two syncs", () => {
    const client = makeFakeEpicClient({
      assets: () => Effect.succeed([asset()]),
      catalogItems: () => Effect.succeed([catalogItem()]),
    });
    return run(
      Effect.gen(function* () {
        const first = yield* syncLibrary(USER_ID, NOW);
        expect(first.games).toBe(1);
        const owned1 = yield* userOwns(USER_ID);
        expect(owned1).toHaveLength(1);

        // Второй прогон того же набора ассетов не заводит новую игру каталога —
        // тот же `appName` даёт тот же `appId` (upsert, не новая строка `games`).
        const second = yield* syncLibrary(
          USER_ID,
          new Date(NOW.getTime() + 1000),
        );
        expect(second.games).toBe(1);
        const owned2 = yield* userOwns(USER_ID);
        expect(owned2).toEqual(owned1);
      }),
      client.layer,
    );
  });

  it("fresh catalog (<7 days) is not fetched again", () => {
    const client = makeFakeEpicClient({
      assets: () => Effect.succeed([asset()]),
      catalogItems: () => Effect.succeed([catalogItem()]),
    });
    return run(
      Effect.gen(function* () {
        yield* syncLibrary(USER_ID, NOW);
        expect(
          client.calls.filter((call) => call.name === "catalogItems"),
        ).toHaveLength(1);

        // Через сутки каталог ещё свежий (TTL — 7 суток) — повторный запрос каталога не идёт.
        yield* syncLibrary(
          USER_ID,
          new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
        );
        expect(
          client.calls.filter((call) => call.name === "catalogItems"),
        ).toHaveLength(1);
      }),
      client.layer,
    );
  });

  it("sync keeps the user's Steam rows and drops EGS games no longer in assets", () => {
    // Один фейковый клиент на весь тест (одна тестовая БД из одного `run`) — между
    // синхронизациями переключает, что отдаёт Epic, через `phase`.
    let phase: "first" | "second" = "first";
    const client = makeFakeEpicClient({
      assets: () =>
        Effect.succeed(
          phase === "first"
            ? [
                asset({ appName: "game-1" }),
                asset({ appName: "game-2", catalogItemId: "cat-2" }),
              ]
            : [asset({ appName: "game-1" })],
        ),
      catalogItems: () =>
        Effect.succeed(
          phase === "first"
            ? [
                catalogItem({ id: "cat-1" }),
                catalogItem({ id: "cat-2", title: "Game Two" }),
              ]
            : [],
        ),
    });
    return run(
      Effect.gen(function* () {
        yield* seedSteamOwnership(USER_ID, 440);
        yield* syncLibrary(USER_ID, NOW);
        const afterFirst = yield* userOwns(USER_ID);
        expect(afterFirst).toHaveLength(3); // 440 (Steam) + две игры EGS
        expect(afterFirst).toContain(440);

        // Второй прогон: Epic больше не отдаёт `game-2` — её владение должно исчезнуть,
        // а строка Steam (440) должна остаться нетронутой.
        phase = "second";
        yield* syncLibrary(USER_ID, new Date(NOW.getTime() + 1000));
        const afterSecond = yield* userOwns(USER_ID);
        expect(afterSecond).toContain(440);
        expect(afterSecond).toHaveLength(2); // 440 (Steam) + только `game-1`
      }),
      client.layer,
    );
  });

  it("sync sets syncedAt, clears syncRequestedAt and updates buildVersion", () => {
    const client = makeFakeEpicClient({
      assets: () => Effect.succeed([asset({ buildVersion: "42" })]),
      catalogItems: () => Effect.succeed([catalogItem()]),
    });
    return run(
      Effect.gen(function* () {
        yield* syncLibrary(USER_ID, NOW);

        const account = yield* epicAccountOf(USER_ID);
        expect(account?.syncedAt?.toISOString()).toBe(NOW.toISOString());
        expect(account?.syncRequestedAt).toBeNull();
        expect(account?.syncError).toBeNull();

        const owned = yield* userOwns(USER_ID);
        const row = yield* egsGameOf(owned[0]!);
        expect(row?.buildVersion).toBe("42");
      }),
      client.layer,
    );
  });

  it("catalog older than 7 days is fetched again", () => {
    const client = makeFakeEpicClient({
      assets: () => Effect.succeed([asset()]),
      catalogItems: () => Effect.succeed([catalogItem()]),
    });
    return run(
      Effect.gen(function* () {
        yield* syncLibrary(USER_ID, NOW);
        expect(
          client.calls.filter((call) => call.name === "catalogItems"),
        ).toHaveLength(1);

        // Через 8 суток (> CATALOG_TTL — 7 суток) каталог считается устаревшим — запрос повторяется.
        yield* syncLibrary(
          USER_ID,
          new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000),
        );
        expect(
          client.calls.filter((call) => call.name === "catalogItems"),
        ).toHaveLength(2);
      }),
      client.layer,
    );
  });

  it("catalog requests are batched at <=50 ids and grouped by namespace", () => {
    const nsAIds = Array.from({ length: 60 }, (_, i) => `cat-a-${i}`);
    const nsBIds = Array.from({ length: 50 }, (_, i) => `cat-b-${i}`);
    const assetsList = [
      ...nsAIds.map((id, i) =>
        asset({ appName: `a-${i}`, namespace: "ns-a", catalogItemId: id }),
      ),
      ...nsBIds.map((id, i) =>
        asset({ appName: `b-${i}`, namespace: "ns-b", catalogItemId: id }),
      ),
    ];
    const client = makeFakeEpicClient({
      assets: () => Effect.succeed(assetsList),
      catalogItems: (_accessToken, _namespace, ids) =>
        Effect.succeed(ids.map((id) => catalogItem({ id }))),
    });
    return run(
      Effect.gen(function* () {
        yield* syncLibrary(USER_ID, NOW);
        const catalogCalls = client.calls.filter(
          (call) => call.name === "catalogItems",
        );

        for (const call of catalogCalls) {
          const ids = call.args[2] as ReadonlyArray<string>;
          expect(ids.length).toBeLessThanOrEqual(50);
        }

        const byNamespace = new Map<string, Array<string>>();
        for (const call of catalogCalls) {
          const namespace = call.args[1] as string;
          const ids = call.args[2] as ReadonlyArray<string>;
          byNamespace.set(namespace, [
            ...(byNamespace.get(namespace) ?? []),
            ...ids,
          ]);
        }
        // 60 ns-a + 50 ns-b, пачками по 50 — минимум 3 запроса (2 на ns-a, 1 на ns-b).
        expect(catalogCalls).toHaveLength(3);
        expect(new Set(byNamespace.get("ns-a"))).toEqual(new Set(nsAIds));
        expect(new Set(byNamespace.get("ns-b"))).toEqual(new Set(nsBIds));
      }),
      client.layer,
    );
  });

  it("egs_games.third_party is persisted to the DB", () => {
    const client = makeFakeEpicClient({
      assets: () => Effect.succeed([asset()]),
      catalogItems: () =>
        Effect.succeed([catalogItem({ thirdParty: "EpicLauncher" })]),
    });
    return run(
      Effect.gen(function* () {
        yield* syncLibrary(USER_ID, NOW);
        const owned = yield* userOwns(USER_ID);
        const row = yield* egsGameOf(owned[0]!);
        expect(row?.thirdParty).toBe("EpicLauncher");
      }),
      client.layer,
    );
  });

  it("appId stays the same across a sync that refetches the catalog", () => {
    const client = makeFakeEpicClient({
      assets: () => Effect.succeed([asset()]),
      catalogItems: () => Effect.succeed([catalogItem()]),
    });
    return run(
      Effect.gen(function* () {
        const first = yield* syncLibrary(USER_ID, NOW);
        expect(first.games).toBe(1);
        const owned1 = yield* userOwns(USER_ID);

        // Через 8 суток каталог устарел — перезапрашивается, но appId той же
        // игры (по `appName`) не должен поменяться.
        const second = yield* syncLibrary(
          USER_ID,
          new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000),
        );
        expect(second.games).toBe(1);
        const owned2 = yield* userOwns(USER_ID);
        expect(owned2).toEqual(owned1);
        expect(
          client.calls.filter((call) => call.name === "catalogItems"),
        ).toHaveLength(2);
      }),
      client.layer,
    );
  });

  it("a known game missing from the catalog response stays in the user's library", () => {
    let phase: "first" | "second" = "first";
    const client = makeFakeEpicClient({
      assets: () =>
        Effect.succeed([
          asset({ buildVersion: phase === "first" ? "1" : "2" }),
        ]),
      catalogItems: () =>
        Effect.succeed(phase === "first" ? [catalogItem()] : []),
    });
    return run(
      Effect.gen(function* () {
        const first = yield* syncLibrary(USER_ID, NOW);
        expect(first.games).toBe(1);
        const owned1 = yield* userOwns(USER_ID);
        expect(owned1).toHaveLength(1);

        phase = "second";
        // Каталог устарел (> 7 суток) и запрашивается снова, но Epic в ответе
        // не возвращает карточку для этого `catalogItemId` (пустой список) —
        // игра уже известна (есть строка `egs_games`), владение не должно
        // пропасть, обновляется только версия сборки.
        const second = yield* syncLibrary(
          USER_ID,
          new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000),
        );
        expect(second.games).toBe(1);
        const owned2 = yield* userOwns(USER_ID);
        expect(owned2).toEqual(owned1);

        const row = yield* egsGameOf(owned1[0]!);
        expect(row?.buildVersion).toBe("2");
        // Каталожные поля (взятые в первой синхронизации) остались нетронутыми.
        expect(row?.title).toBe("Game One");
      }),
      client.layer,
    );
  });

  /**
   * Синхронизация, идущая в момент отвязки (`epic.unlink`/админский сброс):
   * библиотеку Epic уже скачали, а строки `epic_accounts` больше нет — писать
   * нечего и некому, иначе EGS-игры остались бы у игрока навсегда (повторной
   * синхронизации у отвязанного аккаунта не будет).
   */
  it("unlink between fetch and write leaves no EGS games and marks nothing", () => {
    let duringFetch: Effect.Effect<void> = Effect.void;
    const client = makeFakeEpicClient({
      assets: () => duringFetch.pipe(Effect.as([asset()])),
      catalogItems: () => Effect.succeed([catalogItem()]),
    });
    return run(
      Effect.gen(function* () {
        const db = yield* Db;
        // Как `EpicLoginRepo.unlink`: строка привязки и EGS-часть библиотеки.
        duringFetch = Effect.gen(function* () {
          yield* db
            .delete(epicAccounts)
            .where(eq(epicAccounts.userId, USER_ID));
          yield* db.delete(userGames).where(eq(userGames.userId, USER_ID));
        }).pipe(Effect.orDie);

        const result = yield* syncLibrary(USER_ID, NOW);
        expect(result.games).toBe(0);
        expect(yield* userOwns(USER_ID)).toEqual([]);
        expect(yield* epicAccountOf(USER_ID)).toBeUndefined();
      }),
      client.layer,
    );
  });

  it("account relinked to another Epic accountId during sync — nothing written, not marked synced", () => {
    let duringFetch: Effect.Effect<void> = Effect.void;
    const client = makeFakeEpicClient({
      assets: () => duringFetch.pipe(Effect.as([asset()])),
      catalogItems: () => Effect.succeed([catalogItem()]),
    });
    return run(
      Effect.gen(function* () {
        const db = yield* Db;
        duringFetch = db
          .update(epicAccounts)
          .set({ accountId: "epic-acc-other" })
          .where(eq(epicAccounts.userId, USER_ID))
          .pipe(Effect.asVoid, Effect.orDie);

        const result = yield* syncLibrary(USER_ID, NOW);
        expect(result.games).toBe(0);
        expect(yield* userOwns(USER_ID)).toEqual([]);
        const account = yield* epicAccountOf(USER_ID);
        expect(account?.syncedAt).toBeNull();
        expect(account?.syncRequestedAt).not.toBeNull();
      }),
      client.layer,
    );
  });
});
