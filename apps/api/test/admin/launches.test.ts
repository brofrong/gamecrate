// RPC `admin.launches.list` (вкладка «Запуски»): чтение отметок из базы и фильтры.
import { describe, expect, it } from "bun:test";
import {
  cloudServers,
  Db,
  games,
  installJobs,
  installStageMarks,
  type SessionStage,
  type SessionState,
  sessions,
  sessionStageMarks,
  sessionStateMarks,
  user,
  workers,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  AdminRpcs,
  type AdminLaunchesQuery,
  type CurrentUserShape,
  EGS_APP_ID_MIN,
  OWN_APP_ID_MIN,
} from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { AdminRpcHandlers } from "../../src/admin/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { OwnGameCatalog } from "../../src/library/OwnGameCatalog";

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

const env = Layer.mergeAll(AdminRpcHandlers, RpcMiddlewares).pipe(
  Layer.provide(fakeAuth),
  Layer.provide(OwnGameCatalog.fromManifests([])),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
) => {
  auth.current = admin;
  return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));
};

const client = RpcTest.makeClient(AdminRpcs);

const list = (query: AdminLaunchesQuery) =>
  Effect.gen(function* () {
    const rpc = yield* client;
    return yield* rpc["admin.launches.list"](query);
  });

/** Сессии создаются в прошлом от «сейчас», чтобы попасть в период `day`. */
const T0 = Date.now() - 2 * 60 * 60 * 1000;
const at = (sec: number, base = T0) => new Date(base + sec * 1000);

const STEAM = 570;
const EPIC = EGS_APP_ID_MIN + 1;
const OWN = OWN_APP_ID_MIN + 1;

const seedBase = Effect.gen(function* () {
  const db = yield* Db;
  yield* db.insert(user).values([
    { id: "u1", name: "Игрок", email: "u1@example.com", emailVerified: false },
    { id: "u2", name: "Второй", email: "u2@example.com", emailVerified: false },
    { id: "u3", name: "Третий", email: "u3@example.com", emailVerified: false },
  ]);
  yield* db.insert(games).values([
    { appId: STEAM, name: "Dota 2" },
    { appId: EPIC, name: "Epic Game" },
    { appId: OWN, name: "Своя игра" },
  ]);
  yield* db.insert(workers).values([
    { id: "home", publicIp: "10.0.0.1", slots: 2 },
    { id: "sel-1", publicIp: "10.0.0.2", slots: 1 },
  ]);
  yield* db.insert(cloudServers).values({
    name: "sel-1",
    workerId: "sel-1",
    state: "ready",
    imageId: "img",
    flavorId: "fl",
    createdAt: at(-60),
    readyAt: at(120),
  });
});

type Seed = {
  readonly id: string;
  readonly userId: string;
  readonly appId: number;
  readonly base?: number;
  readonly state?: SessionState;
  readonly workerId?: string;
  readonly installJobId?: string;
  readonly states: ReadonlyArray<readonly [SessionState, number]>;
  readonly stages?: ReadonlyArray<readonly [SessionStage, number]>;
  /** Без отметок состояний — как сессия до этого релиза. */
  readonly noStateMarks?: boolean;
};

const seedLaunch = (s: Seed) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const base = s.base ?? T0;
    yield* db.insert(sessions).values({
      id: s.id,
      userId: s.userId,
      appId: s.appId,
      state: s.state ?? "ended",
      workerId: s.workerId,
      installJobId: s.installJobId,
      createdAt: at(0, base),
    });
    yield* db
      .delete(sessionStateMarks)
      .where(eq(sessionStateMarks.sessionId, s.id));
    if (!s.noStateMarks)
      yield* db.insert(sessionStateMarks).values(
        s.states.map(([state, sec]) => ({
          sessionId: s.id,
          state,
          at: at(sec, base),
        })),
      );
    if (s.stages?.length)
      yield* db.insert(sessionStageMarks).values(
        s.stages.map(([stage, sec]) => ({
          sessionId: s.id,
          stage,
          at: at(sec, base),
        })),
      );
  });

const played = (
  id: string,
  userId: string,
  appId: number,
  extra: Partial<Seed> = {},
): Seed => ({
  id,
  userId,
  appId,
  states: [
    ["queued", 0],
    ["starting", 30],
    ["playing", 50],
    ["ended", 600],
  ],
  stages: [
    ["computer", 31],
    ["visible", 60],
  ],
  ...extra,
});

describe("admin.launches.list", () => {
  it("player role is rejected", async () => {
    const result = await run(
      Effect.gen(function* () {
        auth.current = player;
        return yield* Effect.flip(list({ period: "day" }));
      }),
    );
    expect(result._tag).toBe("Forbidden");
  });

  it("old sessions without state marks are skipped", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedBase;
        yield* seedLaunch(played("s-old", "u1", STEAM, { noStateMarks: true }));
        return yield* list({ period: "day" });
      }),
    );
    expect(result.launches).toEqual([]);
    expect(result.summary.toPlay).toBeNull();
  });

  it("session in flight at deploy (no creation mark) is skipped", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedBase;
        yield* seedLaunch(
          played("s-midflight", "u1", STEAM, {
            states: [
              ["starting", 30],
              ["playing", 50],
              ["ended", 600],
            ],
          }),
        );
        return yield* list({ period: "day" });
      }),
    );
    expect(result.launches).toEqual([]);
    expect(result.games).toEqual([]);
  });

  it("cloud is taken from the server the session landed on", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedBase;
        yield* seedLaunch(
          played("s-cloud", "u1", STEAM, {
            workerId: "sel-1",
            states: [
              ["queued", 0],
              ["starting", 150],
              ["ended", 600],
            ],
            stages: [["visible", 200]],
          }),
        );
        yield* seedLaunch(
          played("s-home", "u2", STEAM, {
            workerId: "home",
            states: [
              ["queued", 0],
              ["starting", 150],
              ["ended", 600],
            ],
            stages: [["visible", 200]],
          }),
        );
        return yield* list({ period: "day" });
      }),
    );
    const byId = new Map(result.launches.map((l) => [l.sessionId, l]));
    expect(byId.get("s-cloud")?.phases.map((p) => [p.phase, p.ms])).toEqual([
      ["cloud", 120_000],
      ["queue", 30_000],
      ["launch", 50_000],
    ]);
    expect(byId.get("s-home")?.phases.map((p) => p.phase)).toEqual([
      "queue",
      "launch",
    ]);
    expect(byId.get("s-cloud")?.user).toBe("Игрок");
    expect(byId.get("s-cloud")?.gameName).toBe("Dota 2");
  });

  it("install stages come from the session's job", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedBase;
        const db = yield* Db;
        yield* db.insert(installJobs).values({
          id: "job-1",
          appId: STEAM,
          userId: "u1",
          state: "done",
          workerId: "home",
        });
        yield* db.insert(installStageMarks).values([
          { jobId: "job-1", stage: "preparing", at: at(10) },
          { jobId: "job-1", stage: "downloading", at: at(20) },
        ]);
        yield* seedLaunch(
          played("s-inst", "u1", STEAM, {
            workerId: "home",
            installJobId: "job-1",
            states: [
              ["queued", 0],
              ["installing", 5],
              ["queued", 100],
              ["starting", 102],
              ["ended", 600],
            ],
            stages: [["visible", 150]],
          }),
        );
        return yield* list({ period: "day" });
      }),
    );
    const l = result.launches[0];
    expect(l?.withInstall).toBe(true);
    expect(l?.installStages).toEqual([
      { stage: "preparing", ms: 10_000 },
      { stage: "downloading", ms: 80_000 },
    ]);
    expect(
      result.summary.rows.find((r) => r.stage === "downloading")?.medianMs,
    ).toBe(80_000);
  });

  it("filters by store, install, game and period", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedBase;
        const db = yield* Db;
        yield* db.insert(installJobs).values({
          id: "job-e",
          appId: EPIC,
          userId: "u2",
          state: "done",
          workerId: "home",
        });
        yield* seedLaunch(played("s-steam", "u1", STEAM));
        yield* seedLaunch(
          played("s-epic", "u2", EPIC, {
            installJobId: "job-e",
            states: [
              ["queued", 0],
              ["installing", 5],
              ["queued", 20],
              ["starting", 25],
              ["ended", 600],
            ],
          }),
        );
        yield* seedLaunch(played("s-own", "u3", OWN));
        yield* seedLaunch(
          played("s-old", "u1", STEAM, {
            state: "ended",
            base: Date.now() - 3 * 24 * 60 * 60 * 1000,
          }),
        );
        const ids = (q: AdminLaunchesQuery) =>
          list(q).pipe(
            Effect.map((r) => r.launches.map((l) => l.sessionId).sort()),
          );
        return {
          epic: yield* ids({ period: "day", store: "epic" }),
          own: yield* ids({ period: "day", store: "own" }),
          steam: yield* ids({ period: "day", store: "steam" }),
          without: yield* ids({ period: "day", install: "without" }),
          withInstall: yield* ids({ period: "day", install: "with" }),
          game: yield* ids({ period: "week", appId: STEAM }),
          day: yield* ids({ period: "day" }),
          games: (yield* list({ period: "day" })).games,
        };
      }),
    );
    expect(result.epic).toEqual(["s-epic"]);
    expect(result.own).toEqual(["s-own"]);
    expect(result.steam).toEqual(["s-steam"]);
    expect(result.without).toEqual(["s-own", "s-steam"]);
    expect(result.withInstall).toEqual(["s-epic"]);
    expect(result.game).toEqual(["s-old", "s-steam"]);
    expect(result.day).toEqual(["s-epic", "s-own", "s-steam"]);
    expect(result.games).toEqual([
      { appId: STEAM, name: "Dota 2" },
      { appId: EPIC, name: "Epic Game" },
      { appId: OWN, name: "Своя игра" },
    ]);
  });

  it("in-progress launch is listed but not counted", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedBase;
        yield* seedLaunch({
          id: "s-live",
          userId: "u1",
          appId: STEAM,
          state: "installing",
          states: [
            ["queued", 0],
            ["installing", 5],
          ],
        });
        return yield* list({ period: "day" });
      }),
    );
    expect(result.launches.map((l) => l.outcome)).toEqual(["inProgress"]);
    expect(result.summary.finished).toBe(0);
  });
});
