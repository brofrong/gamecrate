// `GET /steam-art/:appId/:kind.jpg`: настоящий адрес картинки у Steam, пачки и кэш.
import { describe, expect, it } from "bun:test";
import { Db, games } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { BunHttpServer } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse, HttpRouter } from "effect/http";
import { SteamArtRoute } from "../../src/library/steamArtRoute";
import { SteamArt } from "../../src/steam/SteamArt";

type Reply = { readonly status?: number; readonly body: unknown };

const hashed = (appId: number) => ({
  id: appId,
  success: 1,
  assets: {
    asset_url_format: `steam/apps/${appId}/\${FILENAME}?t=7`,
    header: "aaa/header.jpg",
    library_capsule: "bbb/library_capsule.jpg",
    library_capsule_2x: "bbb/library_capsule_2x.jpg",
    library_hero: "ccc/library_hero.jpg",
  },
});

const run = <A>(
  reply: (appIds: ReadonlyArray<number>) => Reply,
  body: (ctx: {
    readonly fetch: (path: string) => Promise<Response>;
    /** Какие игры и с какой страной спрашивали у Steam, по запросам. */
    readonly asked: Array<{ appIds: number[]; country: string }>;
  }) => Promise<A>,
) => {
  const asked: Array<{ appIds: number[]; country: string }> = [];
  const steam = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const params = new Map<string, unknown>(request.urlParams);
      const input = JSON.parse(String(params.get("input_json")));
      const appIds = input.ids.map((id: { appid: number }) => id.appid);
      asked.push({ appIds, country: input.context.country_code });
      const { status = 200, body } = reply(appIds);
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(body), { status }),
        ),
      );
    }),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Db;
      yield* db
        .insert(games)
        .values([10, 20, 30].map((appId) => ({ appId, name: `Game ${appId}` })))
        .pipe(Effect.orDie);
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            SteamArtRoute.pipe(
              Layer.provide(SteamArt.layer),
              Layer.provide(steam),
              Layer.provide(Layer.succeed(Db, db)),
              Layer.provide(BunHttpServer.layerHttpServices),
            ),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );
      return yield* Effect.promise(() =>
        body({
          fetch: (path) => app.handler(new Request(`http://localhost${path}`)),
          asked,
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(DbTest)),
  );
};

const items = (appIds: ReadonlyArray<number>): Reply => ({
  body: { response: { store_items: appIds.map(hashed) } },
});

const base = "https://shared.akamai.steamstatic.com/store_item_assets/";

describe("GET /steam-art/:appId/:file", () => {
  it("ведёт на адрес с хешем для каждого вида картинки", async () => {
    await run(items, async ({ fetch }) => {
      const location = async (kind: string) => {
        const response = await fetch(`/steam-art/10/${kind}.jpg`);
        expect(response.status).toBe(302);
        expect(response.headers.get("cache-control")).toContain("public");
        return response.headers.get("location");
      };
      expect(await location("header")).toBe(
        `${base}steam/apps/10/aaa/header.jpg?t=7`,
      );
      expect(await location("hero")).toBe(
        `${base}steam/apps/10/ccc/library_hero.jpg?t=7`,
      );
      expect(await location("cover")).toBe(
        `${base}steam/apps/10/bbb/library_capsule_2x.jpg?t=7`,
      );
    });
  });

  it("одновременные запросы уходят в Steam одной пачкой, повторные — из кэша", async () => {
    await run(items, async ({ fetch, asked }) => {
      await Promise.all(
        [10, 20, 30, 10].map((appId) =>
          fetch(`/steam-art/${appId}/header.jpg`),
        ),
      );
      await fetch("/steam-art/20/cover.jpg");
      expect(asked).toHaveLength(1);
      expect(asked[0]?.appIds.toSorted()).toEqual([10, 20, 30]);
      // Для России Steam прячет картинки игр, которые там не продаются.
      expect(asked[0]?.country).toBe("US");
    });
  });

  it("чужой appId, лишний вид и огромное число — 404 без запроса в Steam", async () => {
    await run(items, async ({ fetch, asked }) => {
      for (const path of [
        "/steam-art/999/header.jpg",
        "/steam-art/10/logo.jpg",
        "/steam-art/9999999999/header.jpg",
        "/steam-art/abc/header.jpg",
      ])
        expect((await fetch(path)).status).toBe(404);
      expect(asked).toEqual([]);
    });
  });

  it("у игры нет картинки или Steam её не знает — 404", async () => {
    await run(
      () => ({
        body: {
          response: {
            store_items: [
              {
                id: 10,
                success: 1,
                assets: { asset_url_format: "steam/apps/10/${FILENAME}" },
              },
              { id: 20, success: 15 },
            ],
          },
        },
      }),
      async ({ fetch }) => {
        for (const appId of [10, 20, 30])
          expect((await fetch(`/steam-art/${appId}/header.jpg`)).status).toBe(
            404,
          );
      },
    );
  });

  it("Steam не ответил — 503, браузер это не запоминает", async () => {
    await run(
      () => ({ status: 500, body: "" }),
      async ({ fetch }) => {
        const response = await fetch("/steam-art/10/header.jpg");
        expect(response.status).toBe(503);
        expect(response.headers.get("cache-control")).toBe("no-store");
      },
    );
  });
});
