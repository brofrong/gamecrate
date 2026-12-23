// Списки и карточки магазина Steam, ключ не нужен. Никогда не падает: `null` — Steam не ответил
// или ответил не тем. Регион — Россия: цены в рублях, а игры, которые там не продаются,
// приходят с `visible: false`.
import type { StoreInfo, StorePrice, TrendingStat } from "@cg/rpc";
import { Array as Arr, Cause, Context, Effect, Layer, Schema } from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientResponse,
} from "effect/http";

export const chartIds = ["topSellers", "mostPlayed", "newReleases"] as const;
export type ChartId = (typeof chartIds)[number];

export type ChartRank = {
  readonly appId: number;
  readonly stat: TrendingStat | null;
  /** Как в `TrendingEntry`. */
  readonly movement?: number | null;
};

export type StoreItem = {
  readonly name: string;
  readonly releasedAt: string | null;
  /** Годится в наши списки: игра, а не программа, и без откровенного 18+. */
  readonly listable: boolean;
  readonly store: StoreInfo;
};

const topSellersUrl =
  "https://api.steampowered.com/IStoreTopSellersService/GetWeeklyTopSellers/v1/";
const mostPlayedUrl =
  "https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/";
const searchUrl = "https://store.steampowered.com/search/results/";
const itemsUrl =
  "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/";

const imageBase = "https://shared.akamai.steamstatic.com/store_item_assets/";
const clipBase = "https://video.akamai.steamstatic.com/store_trailers/";

/** С запасом: программы и игры, закрытые для России, отсеиваются уже по карточкам. */
const chartDepth = 40;

/** Идентификаторы едут в адресе запроса — длинный адрес Steam отклоняет. */
const itemsBatch = 50;

const storeContext = {
  context: { language: "russian", country_code: "RU" },
} as const;

/** `Adult Only Sexual Content` и `Frequent Nudity or Sexual Content`. */
const adultDescriptors: ReadonlySet<number> = new Set([3, 4]);

const TopSellersResponse = Schema.Struct({
  response: Schema.Struct({
    ranks: Schema.Array(
      Schema.Struct({
        appid: Schema.Int,
        rank: Schema.Int,
        last_week_rank: Schema.optional(Schema.Int),
        consecutive_weeks: Schema.optional(Schema.Int),
      }),
    ),
  }),
});

const MostPlayedResponse = Schema.Struct({
  response: Schema.Struct({
    ranks: Schema.Array(
      Schema.Struct({
        appid: Schema.Int,
        rank: Schema.Int,
        last_week_rank: Schema.optional(Schema.Int),
        peak_in_game: Schema.Int,
      }),
    ),
  }),
});

const SearchResponse = Schema.Struct({ results_html: Schema.String });

const optionalString = Schema.optional(Schema.String);

const Item = Schema.Struct({
  appid: Schema.optional(Schema.Int),
  success: Schema.optional(Schema.Int),
  visible: Schema.optional(Schema.Boolean),
  name: optionalString,
  type: Schema.optional(Schema.Int),
  is_free: Schema.optional(Schema.Boolean),
  content_descriptorids: Schema.optional(Schema.Array(Schema.Int)),
  release: Schema.optional(
    Schema.Struct({ steam_release_date: Schema.optional(Schema.Int) }),
  ),
  basic_info: Schema.optional(
    Schema.Struct({ short_description: optionalString }),
  ),
  reviews: Schema.optional(
    Schema.Struct({
      summary_filtered: Schema.optional(
        Schema.Struct({
          review_count: Schema.optional(Schema.Int),
          percent_positive: Schema.optional(Schema.Int),
        }),
      ),
    }),
  ),
  best_purchase_option: Schema.optional(
    Schema.Struct({
      formatted_final_price: optionalString,
      formatted_original_price: optionalString,
      discount_pct: Schema.optional(Schema.Int),
    }),
  ),
  assets: Schema.optional(
    Schema.Struct({
      asset_url_format: optionalString,
      header: optionalString,
      library_capsule: optionalString,
      library_hero: optionalString,
    }),
  ),
  trailers: Schema.optional(
    Schema.Struct({
      highlights: Schema.optional(
        Schema.Array(
          Schema.Struct({
            microtrailer: Schema.optional(
              Schema.Array(
                Schema.Struct({ filename: Schema.String, type: Schema.String }),
              ),
            ),
          }),
        ),
      ),
    }),
  ),
});
type Item = typeof Item.Type;

const ItemsResponse = Schema.Struct({
  response: Schema.Struct({ store_items: Schema.optional(Schema.Array(Item)) }),
});

/** Игру не из прошлого списка Steam отмечает местом 0 или -1. */
const movementOf = (rank: number, lastWeek: number | undefined) =>
  lastWeek === undefined || lastWeek <= 0 ? null : lastWeek - rank;

/** «2339 руб» → «2339 ₽». */
const rubles = (text: string) => text.replace(/\s*руб\.?$/, "\u00a0₽");

const priceOf = (item: Item): StorePrice | null => {
  if (item.is_free === true) return { _tag: "Free" };
  const option = item.best_purchase_option;
  if (option?.formatted_final_price === undefined) return null;
  const discountPercent = option.discount_pct ?? 0;
  return {
    _tag: "Paid",
    text: rubles(option.formatted_final_price),
    fullText:
      discountPercent > 0 && option.formatted_original_price !== undefined
        ? rubles(option.formatted_original_price)
        : null,
    discountPercent,
  };
};

const clipOf = (item: Item): StoreInfo["clip"] => {
  for (const { microtrailer = [] } of item.trailers?.highlights ?? []) {
    const file = (type: string) =>
      microtrailer.find((entry) => entry.type === type)?.filename;
    const webm = file("video/webm");
    const mp4 = file("video/mp4");
    if (webm !== undefined && mp4 !== undefined)
      return { webm: `${clipBase}${webm}`, mp4: `${clipBase}${mp4}` };
  }
  return null;
};

const toStoreItem = (item: Item, name: string): StoreItem => {
  const format = item.assets?.asset_url_format;
  const image = (file: string | undefined) =>
    file === undefined || format === undefined
      ? null
      : `${imageBase}${format.replace("${FILENAME}", () => file)}`;
  const reviews = item.reviews?.summary_filtered;
  const released = item.release?.steam_release_date;
  return {
    name,
    releasedAt:
      released === undefined ? null : new Date(released * 1000).toISOString(),
    listable:
      item.type === 0 &&
      !(item.content_descriptorids ?? []).some((id) =>
        adultDescriptors.has(id),
      ),
    store: {
      capsuleUrl: image(item.assets?.library_capsule),
      headerUrl: image(item.assets?.header),
      heroUrl: image(item.assets?.library_hero),
      shortDescription: item.basic_info?.short_description ?? "",
      price: priceOf(item),
      reviewPercent:
        (reviews?.review_count ?? 0) > 0
          ? (reviews?.percent_positive ?? null)
          : null,
      clip: clipOf(item),
    },
  };
};

/** Комплект в выдаче поиска идёт со списком `1,2` — это не одна игра, пропускаем. */
export const searchAppIds = (html: string): ReadonlyArray<number> => [
  ...new Set(
    [...html.matchAll(/data-ds-appid="(\d+)"/g)].map((match) =>
      Number(match[1]),
    ),
  ),
];

export class SteamChartsApi extends Context.Service<
  SteamChartsApi,
  {
    readonly fetchChart: (
      id: ChartId,
    ) => Effect.Effect<ReadonlyArray<ChartRank> | null>;
    /** Игр, которые в России не продаются или которых Steam не знает, в карте нет. */
    readonly fetchItems: (
      appIds: ReadonlyArray<number>,
    ) => Effect.Effect<ReadonlyMap<number, StoreItem> | null>;
  }
>()("@cg/api/SteamChartsApi") {
  static readonly layer: Layer.Layer<
    SteamChartsApi,
    never,
    HttpClient.HttpClient
  > = Layer.effect(
    SteamChartsApi,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      const getJson = <A, RD>(
        url: string,
        urlParams: Record<string, string>,
        schema: Schema.Decoder<A, RD>,
      ) =>
        client
          .get(url, { urlParams })
          .pipe(
            Effect.flatMap(HttpClientResponse.filterStatusOk),
            Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
            Effect.timeout("15 seconds"),
          );

      const orNull =
        (what: string) =>
        <A, R>(
          effect: Effect.Effect<
            A,
            | HttpClientError.HttpClientError
            | Schema.SchemaError
            | Cause.TimeoutError,
            R
          >,
        ): Effect.Effect<A | null, never, R> =>
          effect.pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                `Steam charts: ${what} unavailable`,
                error._tag,
              ).pipe(Effect.as(null)),
            ),
          );

      const charts: Record<
        ChartId,
        Effect.Effect<ReadonlyArray<ChartRank> | null>
      > = {
        topSellers: getJson(
          topSellersUrl,
          {
            input_json: JSON.stringify({
              country_code: "RU",
              ...storeContext,
              page_count: chartDepth,
            }),
          },
          TopSellersResponse,
        ).pipe(
          Effect.map(({ response }) =>
            response.ranks.map((row): ChartRank => ({
              appId: row.appid,
              stat:
                // Первая неделя бывает и у старых игр (вернулись в топ) — «1 неделя» ни о чём.
                row.consecutive_weeks === undefined || row.consecutive_weeks < 2
                  ? null
                  : { _tag: "Weeks", weeks: row.consecutive_weeks },
              movement: movementOf(row.rank, row.last_week_rank),
            })),
          ),
          orNull("top sellers"),
        ),
        mostPlayed: getJson(mostPlayedUrl, {}, MostPlayedResponse).pipe(
          Effect.map(({ response }) =>
            response.ranks.slice(0, chartDepth).map((row): ChartRank => ({
              appId: row.appid,
              stat: { _tag: "Peak", online: row.peak_in_game },
              movement: movementOf(row.rank, row.last_week_rank),
            })),
          ),
          orNull("most played"),
        ),
        // `ISteamChartsService/GetTopReleasesPages` застрял на феврале 2025, а `new_releases`
        // из `featuredcategories` — все новинки подряд. Популярные отдаёт только поиск, в HTML.
        newReleases: getJson(
          searchUrl,
          {
            query: "",
            start: "0",
            count: String(chartDepth),
            filter: "popularnew",
            sort_by: "Released_DESC",
            category1: "998",
            os: "win",
            infinite: "1",
            cc: "ru",
            l: "russian",
          },
          SearchResponse,
        ).pipe(
          Effect.map(({ results_html }) => {
            const ids = searchAppIds(results_html);
            return ids.length === 0
              ? null
              : ids.map((appId): ChartRank => ({ appId, stat: null }));
          }),
          orNull("new releases"),
        ),
      };

      const fetchItems = (appIds: ReadonlyArray<number>) =>
        Effect.forEach(
          Arr.chunksOf(appIds, itemsBatch),
          (batch) =>
            getJson(
              itemsUrl,
              {
                input_json: JSON.stringify({
                  ids: batch.map((appid) => ({ appid })),
                  ...storeContext,
                  data_request: {
                    include_assets: true,
                    include_basic_info: true,
                    include_release: true,
                    include_reviews: true,
                    include_trailers: true,
                  },
                }),
              },
              ItemsResponse,
            ),
          { concurrency: 2 },
        ).pipe(
          Effect.map(
            (pages): ReadonlyMap<number, StoreItem> =>
              new Map(
                pages
                  .flatMap(({ response }) => response.store_items ?? [])
                  .flatMap((item) =>
                    item.appid === undefined ||
                    item.name === undefined ||
                    item.success !== 1 ||
                    item.visible !== true
                      ? []
                      : [[item.appid, toStoreItem(item, item.name)] as const],
                  ),
              ),
          ),
          orNull("store items"),
        );

      return SteamChartsApi.of({
        fetchChart: (id) => charts[id],
        fetchItems,
      });
    }),
  );
}
