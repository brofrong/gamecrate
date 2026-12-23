import { describe, expect, it } from "bun:test";
import { DbTest } from "@cg/db/test";
import { AchievementsRpcs, type CurrentUserShape } from "@cg/rpc";
import { Effect, Layer, Option, type Scope, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { AchievementsRpcHandlers } from "../../src/achievements/rpc";
import { Achievements } from "../../src/achievements/Achievements";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { seedUser } from "./seed";

const player: CurrentUserShape = {
  id: "u1",
  name: "Игрок",
  image: null,
  role: "player",
  steamId: "765",
  email: null,
  emailVerified: false,
};

const env = Layer.mergeAll(AchievementsRpcHandlers, RpcMiddlewares).pipe(
  Layer.provide(
    Layer.succeed(BetterAuth, {
      handler: async () => new Response(""),
      currentUser: () => Effect.succeed(Option.some(player)),
    }),
  ),
  Layer.provide(Achievements.layer),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
) => Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));

const TZ = { timeZone: "Europe/Moscow" };

describe("achievements.*", () => {
  it("список, поток и открытие — для вошедшего игрока", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedUser("u1", "765");
        const client = yield* RpcTest.makeClient(AchievementsRpcs);
        const [unopened] = yield* client["achievements.watchUnopened"](TZ).pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        const before = yield* client["achievements.list"](TZ);
        const opened = yield* client["achievements.open"]({ id: "steam-link" });
        const after = yield* client["achievements.list"](TZ);
        const missing = yield* Effect.flip(
          client["achievements.open"]({ id: "marathon" }),
        );
        const of = (list: typeof before) =>
          list.items.find((view) => "id" in view && view.id === "steam-link")
            ?._tag;
        return {
          unopened,
          before: of(before),
          opened: opened.name,
          after: of(after),
          missing: missing._tag,
        };
      }),
    );
    expect(result).toEqual({
      unopened: 1,
      before: "Sealed",
      opened: "Со своими вещами",
      after: "Opened",
      missing: "AchievementNotFound",
    });
  });
});
