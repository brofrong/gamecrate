// Картинки карточек «Из ящика»: `PUT /api/admin/own-games/:appId/images` (только админ) и
// публичный `GET /own-games/:appId/:file` из фейкового бакета.
import { describe, expect, it } from "bun:test";
import { Db, ownGames } from "@cg/db";
import { DbTest, seedOwnGame } from "@cg/db/test";
import { eq } from "drizzle-orm";
import type { CurrentUserShape } from "@cg/rpc";
import { BunHttpServer } from "@effect/platform-bun";
import { Effect, Layer, Option } from "effect";
import { HttpRouter } from "effect/http";
import { BetterAuth } from "../../src/auth/auth";
import { OwnGameImagesRoute } from "../../src/ownGames/imagesRoute";
import { saveOwnGameCard } from "../../src/ownGames/OwnGamesAdmin";
import {
  type PackageObject,
  PackageStore,
} from "../../src/ownGames/PackageStore";

const admin: CurrentUserShape = {
  id: "u-admin",
  name: "Админ",
  image: null,
  role: "admin",
  steamId: null,
  email: "admin@example.com",
  emailVerified: true,
};
const player: CurrentUserShape = { ...admin, id: "u-player", role: "player" };

const auth = { current: admin as CurrentUserShape | null };
const fakeAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.sync(() => Option.fromNullishOr(auth.current)),
});

const jpeg = (fill: number) =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xe0, fill, fill, fill, 0xff, 0xd9]);

/** Тест с базой и бакетом; `fetch` — маршрут картинок поверх них. */
const run = <A>(
  body: (ctx: {
    readonly fetch: (path: string, init?: RequestInit) => Promise<Response>;
    readonly objects: Map<string, PackageObject>;
  }) => Effect.Effect<A, never, Db | PackageStore>,
) => {
  auth.current = admin;
  const objects = new Map<string, PackageObject>();
  return Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Db;
      const store = yield* PackageStore;
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            OwnGameImagesRoute.pipe(
              Layer.provide(fakeAuth),
              Layer.provide(Layer.succeed(Db, db)),
              Layer.provide(Layer.succeed(PackageStore, store)),
              Layer.provide(BunHttpServer.layerHttpServices),
            ),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );
      const fetch = (path: string, init?: RequestInit) =>
        app.handler(new Request(`http://localhost${path}`, init));
      return yield* body({ fetch, objects });
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(DbTest, PackageStore.test(objects))),
    ),
  );
};

const put = (bytes: Uint8Array<ArrayBuffer>) => ({
  method: "PUT",
  body: bytes,
  headers: {
    "content-type": "image/jpeg",
    "content-length": String(bytes.length),
  },
});

const promise = <A>(f: () => Promise<A>) => Effect.promise(f);

describe("PUT /api/admin/own-games/:appId/images", () => {
  it("player and anonymous get 403, nothing is stored", async () => {
    const result = await run(({ fetch, objects }) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        auth.current = player;
        const asPlayer = yield* promise(() =>
          fetch(`/api/admin/own-games/${appId}/images`, put(jpeg(1))),
        );
        auth.current = null;
        const anonymous = yield* promise(() =>
          fetch(`/api/admin/own-games/${appId}/images`, put(jpeg(1))),
        );
        return {
          player: asPlayer.status,
          anonymous: anonymous.status,
          stored: objects.size,
        };
      }),
    );
    expect(result).toEqual({ player: 403, anonymous: 403, stored: 0 });
  });

  it("admin gets a hashed file name; same bytes give the same name", async () => {
    const result = await run(({ fetch, objects }) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const first = yield* promise(() =>
          fetch(`/api/admin/own-games/${appId}/images`, put(jpeg(1))),
        );
        const body = (yield* promise(() => first.json())) as { file: string };
        const again = (yield* promise(() =>
          fetch(`/api/admin/own-games/${appId}/images`, put(jpeg(1))).then(
            (r) => r.json(),
          ),
        )) as { file: string };
        return {
          status: first.status,
          file: body.file,
          again: again.file,
          keys: [...objects.keys()],
          appId,
        };
      }),
    );
    expect(result.status).toBe(200);
    expect(result.file).toMatch(/^[0-9a-f]{16}\.jpg$/);
    expect(result.again).toBe(result.file);
    expect(result.keys).toEqual([`images/${result.appId}/${result.file}`]);
  });

  it("rejects a non-JPEG body, an unknown game and a too large body", async () => {
    const result = await run(({ fetch }) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
        const notJpeg = yield* promise(() =>
          fetch(`/api/admin/own-games/${appId}/images`, put(png)),
        );
        const unknown = yield* promise(() =>
          fetch(`/api/admin/own-games/${appId + 9}/images`, put(jpeg(1))),
        );
        const huge = yield* promise(() =>
          fetch(`/api/admin/own-games/${appId}/images`, {
            method: "PUT",
            body: jpeg(1),
            headers: { "content-length": String(8 * 1024 * 1024 + 1) },
          }),
        );
        return {
          notJpeg: notJpeg.status,
          unknown: unknown.status,
          huge: huge.status,
        };
      }),
    );
    expect(result).toEqual({ notJpeg: 400, unknown: 404, huge: 413 });
  });
});

describe("GET /own-games/:appId/:file", () => {
  it("serves the current cover by alias and hashed files as immutable", async () => {
    const result = await run(({ fetch }) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({
          slug: "soh",
          name: "SoH",
          published: true,
        });
        const upload = (bytes: Uint8Array<ArrayBuffer>) =>
          promise(() =>
            fetch(`/api/admin/own-games/${appId}/images`, put(bytes)).then(
              (r) => r.json() as Promise<{ file: string }>,
            ),
          );
        const cover = yield* upload(jpeg(7));
        const shot = yield* upload(jpeg(8));
        const missingAlias = yield* promise(() =>
          fetch(`/own-games/${appId}/cover.jpg`),
        );
        yield* saveOwnGameCard({
          appId,
          name: "SoH",
          description: "",
          controls: [],
          source: null,
          images: {
            cover: cover.file,
            header: null,
            hero: null,
            screenshots: [shot.file],
          },
        });
        const alias = yield* promise(() =>
          fetch(`/own-games/${appId}/cover.jpg`),
        );
        const aliasBytes = new Uint8Array(
          yield* promise(() => alias.arrayBuffer()),
        );
        const hashed = yield* promise(() =>
          fetch(`/own-games/${appId}/${shot.file}`),
        );
        const hashedBytes = new Uint8Array(
          yield* promise(() => hashed.arrayBuffer()),
        );
        const noHeader = yield* promise(() =>
          fetch(`/own-games/${appId}/header.jpg`),
        );
        const foreign = yield* promise(() =>
          fetch(`/own-games/${appId}/shot-1.jpg`),
        );
        const otherGame = yield* promise(() =>
          fetch(`/own-games/${appId + 1}/${shot.file}`),
        );
        const traversal = yield* promise(() =>
          fetch(`/own-games/${appId}/..%2F..%2Fpackages`),
        );
        return {
          missingAlias: missingAlias.status,
          alias: {
            status: alias.status,
            cache: alias.headers.get("cache-control"),
            type: alias.headers.get("content-type"),
            bytes: [...aliasBytes],
          },
          hashed: {
            status: hashed.status,
            cache: hashed.headers.get("cache-control"),
            bytes: [...hashedBytes],
          },
          noHeader: noHeader.status,
          foreign: foreign.status,
          otherGame: otherGame.status,
          traversal: traversal.status,
        };
      }),
    );
    expect(result.missingAlias).toBe(404);
    expect(result.alias).toEqual({
      status: 200,
      cache: "public, max-age=300",
      type: "image/jpeg",
      bytes: [...jpeg(7)],
    });
    expect(result.hashed).toEqual({
      status: 200,
      cache: "public, max-age=31536000, immutable",
      bytes: [...jpeg(8)],
    });
    expect(result.noHeader).toBe(404);
    expect(result.foreign).toBe(404);
    expect(result.otherGame).toBe(404);
    expect(result.traversal).toBe(404);
  });

  it("unpublished game: anonymous gets 404, admin gets 200 with private cache", async () => {
    const result = await run(({ fetch }) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({
          slug: "unpub",
          name: "Unpublished",
          published: false,
        });
        const upload = (bytes: Uint8Array<ArrayBuffer>) =>
          promise(() =>
            fetch(`/api/admin/own-games/${appId}/images`, put(bytes)).then(
              (r) => r.json() as Promise<{ file: string }>,
            ),
          );
        const cover = yield* upload(jpeg(7));
        yield* saveOwnGameCard({
          appId,
          name: "Unpublished",
          description: "",
          controls: [],
          source: null,
          images: {
            cover: cover.file,
            header: null,
            hero: null,
            screenshots: [],
          },
        });
        auth.current = null;
        const anonymous = yield* promise(() =>
          fetch(`/own-games/${appId}/cover.jpg`),
        );
        auth.current = admin;
        const asAdmin = yield* promise(() =>
          fetch(`/own-games/${appId}/cover.jpg`),
        );
        return {
          anonymous: anonymous.status,
          admin: {
            status: asAdmin.status,
            cache: asAdmin.headers.get("cache-control"),
          },
        };
      }),
    );
    expect(result.anonymous).toBe(404);
    expect(result.admin).toEqual({ status: 200, cache: "private, no-store" });
  });

  it("deleting game: anonymous gets 404, admin gets 200 with private cache", async () => {
    const result = await run(({ fetch }) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({
          slug: "deleting",
          name: "Deleting",
          published: true,
        });
        const upload = (bytes: Uint8Array<ArrayBuffer>) =>
          promise(() =>
            fetch(`/api/admin/own-games/${appId}/images`, put(bytes)).then(
              (r) => r.json() as Promise<{ file: string }>,
            ),
          );
        const cover = yield* upload(jpeg(7));
        yield* saveOwnGameCard({
          appId,
          name: "Deleting",
          description: "",
          controls: [],
          source: null,
          images: {
            cover: cover.file,
            header: null,
            hero: null,
            screenshots: [],
          },
        });
        // Mark as deleting
        const db = yield* Db;
        yield* db
          .update(ownGames)
          .set({ deletingAt: new Date() })
          .where(eq(ownGames.appId, appId))
          .pipe(Effect.orDie);
        auth.current = null;
        const anonymous = yield* promise(() =>
          fetch(`/own-games/${appId}/cover.jpg`),
        );
        auth.current = admin;
        const asAdmin = yield* promise(() =>
          fetch(`/own-games/${appId}/cover.jpg`),
        );
        return {
          anonymous: anonymous.status,
          admin: {
            status: asAdmin.status,
            cache: asAdmin.headers.get("cache-control"),
          },
        };
      }),
    );
    expect(result.anonymous).toBe(404);
    expect(result.admin).toEqual({ status: 200, cache: "private, no-store" });
  });
});
