// Сборка списков Steam: отсев, строки `games` для страницы игры, сбои отдельных запросов.
import { describe, expect, it } from "bun:test";
import { Db, games } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { Effect, Layer } from "effect";
import { SteamCharts } from "../../src/library/SteamCharts";
import { ProtonDb } from "../../src/steam/ProtonDb";
import {
  type ChartId,
  type ChartRank,
  SteamChartsApi,
  type StoreItem,
} from "../../src/steam/SteamChartsApi";

const item = (name: string, patch: Partial<StoreItem> = {}): StoreItem => ({
  name,
  releasedAt: "2026-12-22T00:00:00.000Z",
  listable: true,
  store: {
    capsuleUrl: null,
    headerUrl: null,
    heroUrl: null,
    shortDescription: "",
    price: { _tag: "Free" },
    reviewPercent: null,
    clip: null,
  },
  ...patch,
});

const ranks = (...appIds: ReadonlyArray<number>): ReadonlyArray<ChartRank> =>
  appIds.map((appId) => ({ appId, stat: null }));

/** Ответы Steam меняются между проходами. */
type Answers = Record<ChartId, ReadonlyArray<ChartRank> | null> & {
  items: ReadonlyMap<number, StoreItem> | null;
};

const withCharts = <A, E>(
  answers: Answers,
  effect: Effect.Effect<A, E, SteamCharts | Db>,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(Layer.effect(SteamCharts, SteamCharts.make)),
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(
            SteamChartsApi,
            SteamChartsApi.of({
              fetchChart: (id) => Effect.sync(() => answers[id]),
              fetchItems: () => Effect.sync(() => answers.items),
            }),
          ),
          Layer.succeed(
            ProtonDb,
            ProtonDb.of({ fetchTier: () => Effect.succeed("borked") }),
          ),
        ),
      ),
      Effect.provide(DbTest),
      Effect.scoped,
    ),
  );

describe("SteamCharts.refresh", () => {
  it("отсеивает программы и недоступное в России, режет до десяти, заводит игры", async () => {
    const many = Array.from({ length: 12 }, (_, i) => 100 + i);
    const answers: Answers = {
      topSellers: ranks(1, 2, 3),
      mostPlayed: ranks(...many),
      newReleases: ranks(3),
      items: new Map([
        [1, item("Программа", { listable: false })],
        [3, item("Новинка")],
        ...many.map((appId) => [appId, item(`G${appId}`)] as const),
      ]),
    };
    const result = await withCharts(
      answers,
      Effect.gen(function* () {
        const charts = yield* SteamCharts;
        const db = yield* Db;
        // Имя из библиотеки игрока русским из магазина не перебивается.
        yield* db.insert(games).values({ appId: 3, name: "Novelty" });
        const done = yield* charts.refresh;
        return {
          done,
          state: yield* charts.current,
          rows: yield* db.select().from(games),
        };
      }),
    );
    expect(result.done).toBe(true);
    expect(result.state.charts.topSellers.map((g) => g.appId)).toEqual([3]);
    expect(result.state.charts.topSellers[0]?.stat).toBeNull();
    expect(result.state.charts.mostPlayed.length).toBe(10);
    expect(result.state.charts.newReleases[0]?.stat).toEqual({
      _tag: "Released",
      at: "2026-12-22T00:00:00.000Z",
    });
    expect(result.rows.length).toBe(11);
    expect(result.rows.find((row) => row.appId === 3)).toMatchObject({
      name: "Novelty",
      protonTier: "borked",
    });
  });

  it("сбой одного списка оставляет прежний, сбой карточек — всё прежнее", async () => {
    const answers: Answers = {
      topSellers: ranks(1),
      mostPlayed: ranks(2),
      newReleases: ranks(3),
      items: new Map([1, 2, 3, 4].map((id) => [id, item(`G${id}`)])),
    };
    const result = await withCharts(
      answers,
      Effect.gen(function* () {
        const charts = yield* SteamCharts;
        const ids = charts.current.pipe(
          Effect.map(({ charts: lists }) => [
            lists.topSellers.map((g) => g.appId),
            lists.mostPlayed.map((g) => g.appId),
          ]),
        );
        yield* charts.refresh;
        answers.topSellers = null;
        answers.mostPlayed = ranks(4);
        const partial = [yield* charts.refresh, yield* ids];
        answers.items = null;
        answers.mostPlayed = ranks(2);
        const failed = [yield* charts.refresh, yield* ids];
        return { partial, failed };
      }),
    );
    expect(result.partial).toEqual([false, [[1], [4]]]);
    expect(result.failed).toEqual([false, [[1], [4]]]);
  });
});
