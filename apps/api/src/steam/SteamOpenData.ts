// Открытые данные Steam для ачивок, ключ не нужен. Никогда не падает: `null` — Steam не ответил
// или ответил не тем; о молчании помним недолго.
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

const raritiesUrl =
  "https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/";
const itemsUrl =
  "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/";

const CACHE_MS = 24 * 60 * 60_000;

/** Иначе в сбой каждая игра в проходе ждала бы Steam заново, и минутный проход опаздывал бы. */
const SILENCE_MS = 5 * 60_000;

const HORROR_TAG = 1667;

/** Метки идут по популярности: дальше первой десятки «хоррор» стоит и у нехорроров. */
const TAG_COUNT = 10;

const RaritiesResponse = Schema.Struct({
  achievementpercentages: Schema.Struct({
    achievements: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        percent: Schema.Union([Schema.Finite, Schema.FiniteFromString]),
      }),
    ),
  }),
});

const TagsResponse = Schema.Struct({
  response: Schema.Struct({
    store_items: Schema.optional(
      Schema.Array(
        Schema.Struct({ tagids: Schema.optional(Schema.Array(Schema.Int)) }),
      ),
    ),
  }),
});

const cached = <A>(
  lookup: (appId: number) => Effect.Effect<A | null>,
): ((appId: number) => Effect.Effect<A | null>) => {
  const known = new Map<
    number,
    { readonly at: number; readonly value: A | null }
  >();
  return (appId) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const hit = known.get(appId);
      if (
        hit !== undefined &&
        now - hit.at < (hit.value === null ? SILENCE_MS : CACHE_MS)
      )
        return hit.value;
      const value = yield* lookup(appId);
      known.set(appId, { at: now, value });
      return value;
    });
};

export class SteamOpenData extends Context.Service<
  SteamOpenData,
  {
    /** Имя достижения → процент игроков, у которых оно открыто. */
    readonly rarities: (
      appId: number,
    ) => Effect.Effect<ReadonlyMap<string, number> | null>;
    readonly isHorror: (appId: number) => Effect.Effect<boolean | null>;
  }
>()("@cg/api/SteamOpenData") {
  static readonly layer: Layer.Layer<
    SteamOpenData,
    never,
    HttpClient.HttpClient
  > = Layer.effect(
    SteamOpenData,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      const getJson = <A, RD>(
        url: string,
        urlParams: Record<string, string>,
        schema: Schema.Decoder<A, RD>,
      ) =>
        client.get(url, { urlParams }).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
          Effect.timeout("5 seconds"),
          Effect.catch((error) =>
            Effect.logWarning("Steam open data unavailable", error._tag).pipe(
              Effect.as(null),
            ),
          ),
        );

      return SteamOpenData.of({
        rarities: cached((appId) =>
          getJson(
            raritiesUrl,
            { gameid: String(appId) },
            RaritiesResponse,
          ).pipe(
            Effect.map((body) => {
              const list = body?.achievementpercentages.achievements ?? [];
              // У свежей игры Steam ещё не посчитал проценты и отдаёт одни нули.
              return list.every(({ percent }) => percent === 0)
                ? null
                : new Map(list.map(({ name, percent }) => [name, percent]));
            }),
          ),
        ),
        isHorror: cached((appId) =>
          getJson(
            itemsUrl,
            {
              input_json: JSON.stringify({
                ids: [{ appid: appId }],
                // С регионом RU Steam прячет часть игр (Dead by Daylight) вместе с метками.
                context: { language: "english", country_code: "US" },
                data_request: { include_tag_count: TAG_COUNT },
              }),
            },
            TagsResponse,
          ).pipe(
            Effect.map(
              (body) =>
                body?.response.store_items?.[0]?.tagids?.includes(HORROR_TAG) ??
                null,
            ),
          ),
        ),
      });
    }),
  );
}
