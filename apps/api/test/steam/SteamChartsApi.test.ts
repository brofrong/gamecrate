// Разбор ответов Steam: место и движение, цена, картинки с хешем в пути, мягкие сбои.
import { describe, expect, it } from "bun:test";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { SteamChartsApi } from "../../src/steam/SteamChartsApi";

const withSteam = <A>(
  reply: (url: string) => { status?: number; body: unknown },
  use: (api: SteamChartsApi["Service"]) => Effect.Effect<A>,
) =>
  Effect.runPromise(
    SteamChartsApi.use(use).pipe(
      Effect.provide(SteamChartsApi.layer),
      Effect.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            const { status = 200, body } = reply(request.url);
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  typeof body === "string" ? body : JSON.stringify(body),
                  { status },
                ),
              ),
            );
          }),
        ),
      ),
    ),
  );

describe("SteamChartsApi.fetchChart", () => {
  it("mostPlayed: движение вверх, вниз и новичок", async () => {
    const chart = await withSteam(
      () => ({
        body: {
          response: {
            ranks: [
              { rank: 1, appid: 10, last_week_rank: 4, peak_in_game: 900 },
              { rank: 2, appid: 11, last_week_rank: 1, peak_in_game: 800 },
              { rank: 3, appid: 12, last_week_rank: -1, peak_in_game: 700 },
            ],
          },
        },
      }),
      (api) => api.fetchChart("mostPlayed"),
    );
    expect(chart?.map((row) => row.movement)).toEqual([3, -1, null]);
    expect(chart?.[0]?.stat).toEqual({ _tag: "Peak", online: 900 });
  });

  it("newReleases: appid из HTML поиска, комплекты и повторы мимо; пустая выдача — сбой", async () => {
    const html =
      '<a data-ds-appid="7"></a><a data-ds-appid="8,9"></a><a data-ds-appid="7"></a><a data-ds-appid="5"></a>';
    const fetchNew = (results_html: string) =>
      withSteam(
        () => ({ body: { results_html } }),
        (api) => api.fetchChart("newReleases"),
      );
    expect((await fetchNew(html))?.map((row) => row.appId)).toEqual([7, 5]);
    expect(await fetchNew("<div></div>")).toBeNull();
  });

  it("ошибка и чужой ответ — null", async () => {
    for (const reply of [
      { status: 500, body: "" },
      { body: "<html>" },
      { body: { response: {} } },
    ])
      expect(
        await withSteam(
          () => reply,
          (api) => api.fetchChart("topSellers"),
        ),
      ).toBeNull();
  });
});

describe("SteamChartsApi.fetchItems", () => {
  it("цена со скидкой, картинки, ролик; закрытая для России игра пропадает", async () => {
    const items = await withSteam(
      () => ({
        body: {
          response: {
            store_items: [
              {
                appid: 10,
                success: 1,
                visible: true,
                name: "Bodycam",
                type: 0,
                best_purchase_option: {
                  formatted_final_price: "900 руб",
                  formatted_original_price: "1200 руб",
                  discount_pct: 25,
                },
                reviews: {
                  summary_filtered: { review_count: 5, percent_positive: 81 },
                },
                assets: {
                  asset_url_format: "steam/apps/10/${FILENAME}?t=1",
                  header: "abc/header.jpg",
                },
                trailers: {
                  highlights: [
                    {
                      microtrailer: [
                        { filename: "10/m.webm", type: "video/webm" },
                        { filename: "10/m.mp4", type: "video/mp4" },
                      ],
                    },
                  ],
                },
              },
              { appid: 11, success: 1, visible: false, name: "GTA" },
              { appid: 12, success: 1, visible: true, name: "Soft", type: 6 },
              {
                appid: 13,
                success: 1,
                visible: true,
                name: "Adult",
                type: 0,
                is_free: true,
                content_descriptorids: [3],
              },
            ],
          },
        },
      }),
      (api) => api.fetchItems([10, 11, 12, 13]),
    );
    expect([...(items?.keys() ?? [])]).toEqual([10, 12, 13]);
    expect(items?.get(10)).toEqual({
      name: "Bodycam",
      releasedAt: null,
      listable: true,
      store: {
        capsuleUrl: null,
        headerUrl:
          "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/10/abc/header.jpg?t=1",
        heroUrl: null,
        shortDescription: "",
        price: {
          _tag: "Paid",
          text: "900\u00a0₽",
          fullText: "1200\u00a0₽",
          discountPercent: 25,
        },
        reviewPercent: 81,
        clip: {
          webm: "https://video.akamai.steamstatic.com/store_trailers/10/m.webm",
          mp4: "https://video.akamai.steamstatic.com/store_trailers/10/m.mp4",
        },
      },
    });
    expect(items?.get(12)?.listable).toBe(false);
    expect(items?.get(13)?.listable).toBe(false);
    expect(items?.get(13)?.store.price).toEqual({ _tag: "Free" });
  });
});
