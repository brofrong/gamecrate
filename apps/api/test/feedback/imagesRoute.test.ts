// `GET /api/admin/feedback-images/:id`: байты скриншота только админу.
import { describe, expect, it } from "bun:test";
import { Db, feedback, feedbackImages, user } from "@cg/db";
import { DbTest } from "@cg/db/test";
import type { CurrentUserShape } from "@cg/rpc";
import { BunHttpServer } from "@effect/platform-bun";
import { Effect, Layer, Option } from "effect";
import { HttpRouter } from "effect/http";
import { BetterAuth } from "../../src/auth/auth";
import { FeedbackImagesRoute } from "../../src/feedback/imagesRoute";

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

const auth = { current: admin };
const fakeAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.sync(() => Option.some(auth.current)),
});

const imageId = crypto.randomUUID();
const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7, 0xff, 0xd9]);

const requests = (paths: ReadonlyArray<readonly [CurrentUserShape, string]>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Db;
      yield* db
        .insert(user)
        .values({ id: player.id, name: "Игрок", email: "p@example.com" });
      yield* db
        .insert(feedback)
        .values({ id: "f1", kind: "bug", userId: player.id, text: "x" });
      yield* db.insert(feedbackImages).values({
        id: imageId,
        feedbackId: "f1",
        position: 0,
        slot: "bug",
        bytes: Buffer.from(bytes),
      });
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            FeedbackImagesRoute.pipe(
              Layer.provide(fakeAuth),
              Layer.provide(Layer.succeed(Db, db)),
              Layer.provide(BunHttpServer.layerHttpServices),
            ),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );
      const out: Array<Response> = [];
      for (const [who, path] of paths) {
        auth.current = who;
        out.push(
          yield* Effect.promise(() =>
            app.handler(new Request(`http://localhost${path}`)),
          ),
        );
      }
      return out;
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(DbTest)),
  );

describe("feedback images route", () => {
  it("serves the JPEG to an admin only", async () => {
    const [ok, forbidden, missing] = await requests([
      [admin, `/api/admin/feedback-images/${imageId}`],
      [player, `/api/admin/feedback-images/${imageId}`],
      [admin, `/api/admin/feedback-images/${crypto.randomUUID()}`],
    ]);
    expect(ok?.status).toBe(200);
    expect(ok?.headers.get("content-type")).toBe("image/jpeg");
    expect(ok?.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(ok?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await ok!.arrayBuffer())).toEqual(bytes);
    expect(forbidden?.status).toBe(403);
    expect(missing?.status).toBe(404);
  });
});
