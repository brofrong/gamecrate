// Настоящие адреса картинок игры. У новых игр в пути хеш файла
// (`steam/apps/<appId>/<хеш>/header.jpg`), по одному appId его не угадать.
import type { SteamArtKind } from "@cg/rpc";
import {
  Cache,
  Context,
  Data,
  Effect,
  Exit,
  Layer,
  Request,
  RequestResolver,
  Schema,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

const itemsUrl =
  "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/";
const imageBase = "https://shared.akamai.steamstatic.com/store_item_assets/";

/** Идентификаторы едут в адресе запроса — длинный адрес Steam отклоняет. */
const batchSize = 50;

/** Не для всех стран Steam отдаёт картинки: в России скрыты игры, которые там не продаются. */
const storeContext = { language: "russian", country_code: "US" } as const;

export type SteamArtUrls = Readonly<Record<SteamArtKind, string | null>>;

const noArt: SteamArtUrls = { header: null, hero: null, cover: null };

export class SteamArtUnavailable extends Data.TaggedError(
  "SteamArtUnavailable",
) {}

const optionalString = Schema.optional(Schema.String);

const ItemsResponse = Schema.Struct({
  response: Schema.Struct({
    store_items: Schema.optional(
      Schema.Array(
        Schema.Struct({
          // `appid` у неизвестной игры — 0, `id` повторяет запрошенный.
          id: Schema.optional(Schema.Int),
          assets: Schema.optional(
            Schema.Struct({
              asset_url_format: optionalString,
              header: optionalString,
              library_capsule: optionalString,
              library_capsule_2x: optionalString,
              library_hero: optionalString,
            }),
          ),
        }),
      ),
    ),
  }),
});
type Item = NonNullable<
  (typeof ItemsResponse.Type)["response"]["store_items"]
>[number];

const artOf = ({ assets }: Item): SteamArtUrls => {
  const format = assets?.asset_url_format;
  if (assets === undefined || format === undefined) return noArt;
  const image = (file: string | undefined) =>
    file === undefined
      ? null
      : `${imageBase}${format.replace("${FILENAME}", () => file)}`;
  return {
    header: image(assets.header),
    hero: image(assets.library_hero),
    cover: image(assets.library_capsule_2x ?? assets.library_capsule),
  };
};

class ArtRequest extends Request.TaggedClass("ArtRequest")<
  { readonly appId: number },
  SteamArtUrls,
  SteamArtUnavailable
> {}

export class SteamArt extends Context.Service<
  SteamArt,
  {
    /** `null` у вида — такой картинки у игры нет. */
    readonly urls: (
      appId: number,
    ) => Effect.Effect<SteamArtUrls, SteamArtUnavailable>;
  }
>()("@cg/api/SteamArt") {
  static readonly layer: Layer.Layer<SteamArt, never, HttpClient.HttpClient> =
    Layer.effect(
      SteamArt,
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;

        const fetchArt = (appIds: ReadonlyArray<number>) =>
          client
            .get(itemsUrl, {
              urlParams: {
                input_json: JSON.stringify({
                  ids: appIds.map((appid) => ({ appid })),
                  context: storeContext,
                  data_request: { include_assets: true },
                }),
              },
            })
            .pipe(
              Effect.flatMap(HttpClientResponse.filterStatusOk),
              Effect.flatMap(HttpClientResponse.schemaBodyJson(ItemsResponse)),
              Effect.timeout("10 seconds"),
              Effect.map(
                ({ response }) =>
                  new Map(
                    (response.store_items ?? []).map(
                      (item) => [item.id, artOf(item)] as const,
                    ),
                  ),
              ),
              Effect.catch((error) =>
                Effect.logWarning("Steam art unavailable", error._tag).pipe(
                  Effect.andThen(Effect.fail(new SteamArtUnavailable())),
                ),
              ),
            );

        // Страница библиотеки просит десятки картинок сразу — в Steam они уходят одной пачкой.
        const resolver = RequestResolver.make<ArtRequest>((entries) =>
          Effect.gen(function* () {
            const art = yield* fetchArt(
              entries.map(({ request }) => request.appId),
            );
            for (const entry of entries)
              entry.completeUnsafe(
                Exit.succeed(art.get(entry.request.appId) ?? noArt),
              );
          }),
        ).pipe(
          RequestResolver.setDelay("30 millis"),
          RequestResolver.batchN(batchSize),
        );

        const cache = yield* Cache.makeWith(
          (appId: number) =>
            Effect.request(new ArtRequest({ appId }), resolver),
          {
            capacity: 10_000,
            timeToLive: (exit) => {
              if (Exit.isFailure(exit)) return "30 seconds";
              return exit.value === noArt ? "1 hour" : "1 day";
            },
          },
        );

        return SteamArt.of({ urls: (appId) => Cache.get(cache, appId) });
      }),
    );
}
