// RPC `feedback.*` и `admin.feedback.*` на тестовой базе.
import { describe, expect, it } from "bun:test";
import { Db, games, sessions, user } from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  AdminRpcs,
  type CurrentUserShape,
  FeedbackRpcs,
  type SurveyAnswers,
} from "@cg/rpc";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { AdminRpcHandlers } from "../../src/admin/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { FeedbackRpcHandlers } from "../../src/feedback/rpc";
import { PackageStore } from "../../src/ownGames/PackageStore";

const player: CurrentUserShape = {
  id: "u-player",
  name: "Игрок",
  image: null,
  role: "player",
  steamId: null,
  email: "player@example.com",
  emailVerified: true,
};
const admin: CurrentUserShape = { ...player, id: "u-admin", role: "admin" };

const auth = { current: player };
const fakeAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.sync(() => Option.some(auth.current)),
});

const env = Layer.mergeAll(
  FeedbackRpcHandlers,
  AdminRpcHandlers,
  RpcMiddlewares,
).pipe(
  Layer.provide(fakeAuth),
  Layer.provide(PackageStore.none),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
) => {
  auth.current = player;
  return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));
};

const feedbackClient = RpcTest.makeClient(FeedbackRpcs);
const adminClient = RpcTest.makeClient(AdminRpcs);

const answers: SurveyAnswers = {
  rating: 4,
  store: "steam",
  unclear: "",
  problems: ["lag"],
  problemsText: "подлагивало",
  liked: "",
  change: "",
  wouldUse: "yes",
  wouldUseWhy: "",
  other: "",
};

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString("base64");

const seed = Effect.gen(function* () {
  const db = yield* Db;
  yield* db.insert(user).values([
    { id: player.id, name: player.name, email: "player@example.com" },
    { id: admin.id, name: "Админ", email: "admin@example.com" },
  ]);
  yield* db.insert(games).values({ appId: 570, name: "Dota 2" });
  const now = Date.now();
  yield* db.insert(sessions).values([
    {
      id: "s-old",
      userId: player.id,
      appId: 570,
      state: "ended",
      createdAt: new Date(now - 60 * 60_000),
      endedAt: new Date(now - 50 * 60_000),
    },
    {
      id: "s-last",
      userId: player.id,
      appId: 570,
      state: "failed",
      createdAt: new Date(now - 20 * 60_000),
      endedAt: new Date(now - 10 * 60_000),
    },
  ]);
});

describe("feedback.pending", () => {
  it("returns the latest finished session, then null after dismiss", async () => {
    const [before, after] = await run(
      Effect.gen(function* () {
        yield* seed;
        const rpc = yield* feedbackClient;
        const before = yield* rpc["feedback.pending"]();
        yield* rpc["feedback.dismiss"]({ sessionId: "s-last" });
        yield* rpc["feedback.dismiss"]({ sessionId: "s-last" });
        return [before, yield* rpc["feedback.pending"]()] as const;
      }),
    );
    expect(before).toEqual({
      sessionId: "s-last",
      appId: 570,
      gameName: "Dota 2",
      store: "steam",
    });
    expect(after).toBeNull();
  });

  it("is null while a session is running", async () => {
    const pending = await run(
      Effect.gen(function* () {
        yield* seed;
        const db = yield* Db;
        yield* db.insert(sessions).values({
          id: "s-live",
          userId: player.id,
          appId: 570,
          state: "playing",
        });
        return yield* (yield* feedbackClient)["feedback.pending"]();
      }),
    );
    expect(pending).toBeNull();
  });
});

describe("feedback.submitSurvey", () => {
  it("stores once, hides the prompt and rejects a repeat", async () => {
    const [pending, repeat, list] = await run(
      Effect.gen(function* () {
        yield* seed;
        const rpc = yield* feedbackClient;
        yield* rpc["feedback.submitSurvey"]({
          sessionId: "s-last",
          answers,
          images: [{ slot: "problems", base64: jpeg }],
        });
        const pending = yield* rpc["feedback.pending"]();
        const repeat = yield* rpc["feedback.submitSurvey"]({
          sessionId: "s-last",
          answers,
          images: [],
        }).pipe(Effect.flip);
        auth.current = admin;
        const list = yield* (yield* adminClient)["admin.feedback.list"]({});
        return [pending, repeat, list] as const;
      }),
    );
    expect(pending).toBeNull();
    expect(repeat._tag).toBe("FeedbackSessionUnavailable");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      kind: "survey",
      userId: player.id,
      userEmail: "player@example.com",
      sessionId: "s-last",
      appId: 570,
      gameName: "Dota 2",
      answers,
      text: null,
    });
    expect(list[0]?.images).toHaveLength(1);
    expect(list[0]?.images[0]?.slot).toBe("problems");
  });

  it("rejects a non-JPEG image and stores nothing", async () => {
    const [error, list] = await run(
      Effect.gen(function* () {
        yield* seed;
        const rpc = yield* feedbackClient;
        const error = yield* rpc["feedback.submitSurvey"]({
          sessionId: "s-last",
          answers,
          images: [
            { slot: "problems", base64: jpeg },
            { slot: "other", base64: png },
          ],
        }).pipe(Effect.flip);
        auth.current = admin;
        const list = yield* (yield* adminClient)["admin.feedback.list"]({});
        return [error, list] as const;
      }),
    );
    expect(error._tag).toBe("FeedbackImageInvalid");
    expect(list).toHaveLength(0);
  });

  it("rejects someone else's session", async () => {
    const error = await run(
      Effect.gen(function* () {
        yield* seed;
        auth.current = admin;
        const rpc = yield* feedbackClient;
        return yield* rpc["feedback.submitSurvey"]({
          sessionId: "s-last",
          answers,
          images: [],
        }).pipe(Effect.flip);
      }),
    );
    expect(error._tag).toBe("FeedbackSessionUnavailable");
  });
});

describe("feedback.reportBug", () => {
  it("shows up in the admin list filtered by kind", async () => {
    const [bugs, surveys] = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* (yield* feedbackClient)["feedback.reportBug"]({
          text: "кнопка не жмётся",
          page: "/app",
          images: [{ slot: "bug", base64: jpeg }],
        });
        auth.current = admin;
        const rpc = yield* adminClient;
        return [
          yield* rpc["admin.feedback.list"]({ kind: "bug" }),
          yield* rpc["admin.feedback.list"]({ kind: "survey" }),
        ] as const;
      }),
    );
    expect(surveys).toHaveLength(0);
    expect(bugs).toHaveLength(1);
    expect(bugs[0]).toMatchObject({
      kind: "bug",
      text: "кнопка не жмётся",
      page: "/app",
      answers: null,
      sessionId: null,
      gameName: null,
    });
    expect(bugs[0]?.images.map((image) => image.slot)).toEqual(["bug"]);
  });
});

describe("admin.feedback.setConfirmed", () => {
  it("подтверждает баг и снимает отметку, а опрос не подтвердить", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        const rpc = yield* feedbackClient;
        yield* rpc["feedback.reportBug"]({
          text: "кнопка не жмётся",
          page: "/app",
          images: [],
        });
        yield* rpc["feedback.submitSurvey"]({
          sessionId: "s-last",
          answers,
          images: [],
        });
        auth.current = admin;
        const panel = yield* adminClient;
        const marks = panel["admin.feedback.list"]({}).pipe(
          Effect.map((items) =>
            Object.fromEntries(
              items.map(({ kind, confirmed }) => [kind, confirmed]),
            ),
          ),
        );
        const ids = Object.fromEntries(
          (yield* panel["admin.feedback.list"]({})).map(({ kind, id }) => [
            kind,
            id,
          ]),
        );
        const set = (id: string | undefined, confirmed: boolean) =>
          panel["admin.feedback.setConfirmed"]({ id: id ?? "", confirmed });
        return {
          before: yield* marks,
          bug: yield* set(ids["bug"], true),
          again: yield* set(ids["bug"], true),
          survey: yield* set(ids["survey"], true),
          unknown: yield* set("нет такого", true),
          confirmed: yield* marks,
          undo: yield* set(ids["bug"], false),
          after: yield* marks,
        };
      }),
    );
    expect(result).toEqual({
      before: { bug: false, survey: false },
      bug: true,
      again: true,
      survey: false,
      unknown: false,
      confirmed: { bug: true, survey: false },
      undo: true,
      after: { bug: false, survey: false },
    });
  });

  it("игроку не доступно", async () => {
    const error = await run(
      Effect.gen(function* () {
        yield* seed;
        const panel = yield* adminClient;
        return yield* panel["admin.feedback.setConfirmed"]({
          id: "x",
          confirmed: true,
        }).pipe(Effect.flip);
      }),
    );
    expect(error._tag).toBe("Forbidden");
  });
});
