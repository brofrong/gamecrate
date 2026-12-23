// Списки Steam для «В тренде». Живут в памяти: после перезапуска собираются заново за секунды.
// Список не скачался — остаётся прежний.
import { Db, games } from "@cg/db";
import { EGS_APP_ID_MIN, type TrendingStat } from "@cg/rpc";
import { Cause, Context, DateTime, Effect, Layer, Ref } from "effect";
import type { ProtonDb } from "../steam/ProtonDb";
import {
  type ChartId,
  type ChartRank,
  chartIds,
  SteamChartsApi,
  type StoreItem,
} from "../steam/SteamChartsApi";
import { crateTop, TOP_SIZE } from "./CrateTop";
import { refreshTiers } from "./LibraryService";

export type ChartGame = {
  readonly appId: number;
  readonly name: string;
  readonly stat: TrendingStat | null;
  readonly movement?: number | null;
};

export type ChartsState = {
  readonly charts: Readonly<Record<ChartId, ReadonlyArray<ChartGame>>>;
  /** Карточки магазина игр из списков и из топа GameCrate. */
  readonly items: ReadonlyMap<number, StoreItem>;
};

export const emptyCharts: ChartsState = {
  charts: { topSellers: [], mostPlayed: [], newReleases: [] },
  items: new Map(),
};

type Ranks = Record<ChartId, ReadonlyArray<ChartRank>>;

const toGames = (
  id: ChartId,
  ranks: ReadonlyArray<ChartRank>,
  items: ReadonlyMap<number, StoreItem>,
): ReadonlyArray<ChartGame> =>
  ranks
    .flatMap((rank): ReadonlyArray<ChartGame> => {
      const item = items.get(rank.appId);
      if (item === undefined || !item.listable) return [];
      return [
        {
          appId: rank.appId,
          name: item.name,
          stat:
            id === "newReleases" && item.releasedAt !== null
              ? { _tag: "Released", at: item.releasedAt }
              : rank.stat,
          ...(rank.movement !== undefined ? { movement: rank.movement } : {}),
        },
      ];
    })
    .slice(0, TOP_SIZE);

/** Без строки в `games` страница игры ответит `GameNotFound`, а описание не закэшировать. */
const saveGames = (list: ReadonlyArray<ChartGame>) =>
  list.length === 0
    ? Effect.void
    : Db.use((db) =>
        db
          .insert(games)
          .values(
            [...new Map(list.map((game) => [game.appId, game])).values()]
              .toSorted((a, b) => a.appId - b.appId)
              .map(({ appId, name }) => ({ appId, name })),
          )
          // Имя из библиотеки игрока не перебиваем русским из магазина: они менялись бы по кругу.
          .onConflictDoNothing(),
      ).pipe(Effect.orDie);

export class SteamCharts extends Context.Service<
  SteamCharts,
  {
    readonly current: Effect.Effect<ChartsState>;
    /** Один проход; `false` — часть данных Steam не отдал. */
    readonly refresh: Effect.Effect<boolean>;
  }
>()("@cg/api/SteamCharts") {
  static readonly make = Effect.gen(function* () {
    const api = yield* SteamChartsApi;
    const context = yield* Effect.context<Db | ProtonDb>();
    const state = yield* Ref.make(emptyCharts);
    const ranksRef = yield* Ref.make<Ranks>({
      topSellers: [],
      mostPlayed: [],
      newReleases: [],
    });

    const pass = Effect.gen(function* () {
      const fetched = yield* Effect.forEach(
        chartIds,
        (id) => api.fetchChart(id).pipe(Effect.map((ranks) => ({ id, ranks }))),
        { concurrency: "unbounded" },
      );
      const ranks = { ...(yield* Ref.get(ranksRef)) };
      for (const { id, ranks: list } of fetched)
        if (list !== null) ranks[id] = list;
      yield* Ref.set(ranksRef, ranks);

      const crate = yield* crateTop(yield* DateTime.nowAsDate);
      const items = yield* api.fetchItems([
        ...new Set([
          ...crate
            .map((game) => game.appId)
            .filter((appId) => appId < EGS_APP_ID_MIN),
          ...chartIds.flatMap((id) => ranks[id].map((rank) => rank.appId)),
        ]),
      ]);
      if (items === null) return false;

      const charts = {
        topSellers: toGames("topSellers", ranks.topSellers, items),
        mostPlayed: toGames("mostPlayed", ranks.mostPlayed, items),
        newReleases: toGames("newReleases", ranks.newReleases, items),
      };
      const listed = chartIds.flatMap((id) => charts[id]);
      // Сначала строки `games`, потом показ: карточка не должна вести на «игра не найдена».
      yield* saveGames(listed);
      yield* Ref.set(state, { charts, items });
      yield* refreshTiers(listed.map((game) => game.appId));
      return fetched.every(({ ranks: list }) => list !== null);
    });

    return SteamCharts.of({
      current: Ref.get(state),
      refresh: pass.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "Steam charts refresh failed",
                Cause.pretty(cause),
              ).pipe(Effect.as(false)),
        ),
        Effect.provide(context),
      ),
    });
  });

  static readonly layer: Layer.Layer<
    SteamCharts,
    never,
    Db | ProtonDb | SteamChartsApi
  > = Layer.effect(
    SteamCharts,
    Effect.gen(function* () {
      const charts = yield* SteamCharts.make;
      yield* charts.refresh.pipe(
        Effect.flatMap((done) => Effect.sleep(done ? "1 hour" : "5 minutes")),
        Effect.forever,
        Effect.forkScoped,
      );
      return charts;
    }),
  );
}
