// RPC `share.*` на временной БД: сторона владельца «Ссылки на сессию» —
// код, права гостей (геймпад, клавиатура/мышь), выгон, поток представления.
import { describe, expect, it } from "bun:test";
import { Db, games, sessionGuests, sessions, user } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { isShareCode, type CurrentUserShape, ShareRpcs } from "@cg/rpc";
import { asc, eq } from "drizzle-orm";
import {
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Result,
  type Scope,
  Stream,
} from "effect";
import { RpcTest } from "effect/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { SessionEvents } from "../../src/session/SessionEvents";
import { ShareRpcHandlers } from "../../src/share/rpc";

const player = (id: string): CurrentUserShape => ({
  id,
  name: id,
  image: null,
  role: "player",
  steamId: null,
  email: null,
  emailVerified: false,
});
const alice = player("u-alice");
const bob = player("u-bob");

/** Better Auth-заглушка: пользователь сессии — `auth.current` на момент вызова. */
const auth = { current: alice as CurrentUserShape | null };
const fakeAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.sync(() => Option.fromNullishOr(auth.current)),
});

const env = Layer.mergeAll(ShareRpcHandlers, RpcMiddlewares).pipe(
  Layer.provide(fakeAuth),
  Layer.provide(SessionEvents.layer),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
) => {
  auth.current = alice;
  return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));
};

const client = RpcTest.makeClient(ShareRpcs);

/** alice и bob в базе, игра Hades (10) — свои сессии заводим напрямую (см. `newSession`). */
const seed = Effect.gen(function* () {
  const db = yield* Db;
  yield* db.insert(user).values(
    [alice, bob].map((u) => ({
      id: u.id,
      name: u.name,
      email: `${u.id}@example.test`,
    })),
  );
  yield* db.insert(games).values({ appId: 10, name: "Hades" });
});

/**
 * Сессия без похода через `session.start` — `share.*` не трогает очередь/
 * тарифы, поэтому тестам нужна только строка `sessions` с нужными полями
 * «Ссылки на сессию». По умолчанию — активная (`playing`), с токеном
 * владельца и без защищённого режима (можно делиться, стрим ещё не поднят).
 */
const newSession = (
  id: string,
  values: Partial<typeof sessions.$inferInsert> = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(sessions).values({
      id,
      userId: alice.id,
      appId: 10,
      state: "playing",
      streamToken: `tok-${id}`,
      ...values,
    });
  });

/** Гость сессии — напрямую в `session_guests` (вход по ссылке — задача 8). */
const newGuest = (
  id: string,
  sessionId: string,
  values: Partial<typeof sessionGuests.$inferInsert> = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(sessionGuests).values({
      id,
      sessionId,
      name: "Гость",
      secretHash: `hash-${id}`,
      streamToken: `guest-tok-${id}`,
      ...values,
    });
  });

const sessionRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select().from(sessions).where(eq(sessions.id, id));
    if (row === undefined) return yield* Effect.die(`no session ${id}`);
    return row;
  });

const guestRows = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(sessionGuests)
      .where(eq(sessionGuests.sessionId, sessionId))
      .orderBy(asc(sessionGuests.joinedAt));
  });

describe("share rpc", () => {
  it("share.create: код из 6 символов без похожих букв, повторно тот же; access_version +1 один раз", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1");
        const rpc = yield* client;
        const first = yield* rpc["share.create"]({ sessionId: "s1" });
        const second = yield* rpc["share.create"]({ sessionId: "s1" });
        const row = yield* sessionRow("s1");
        return { first, second, row };
      }),
    );
    expect(isShareCode(result.first.code)).toBe(true);
    expect(result.second.code).toBe(result.first.code);
    expect(result.row.shareCode).toBe(result.first.code);
    expect(result.row.accessVersion).toBe(1);
  });

  it("share.create: код старого формата (12 символов) заменяется новым коротким", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", { shareCode: "k3F9xQ2aB7cD" });
        const rpc = yield* client;
        const created = yield* rpc["share.create"]({ sessionId: "s1" });
        const row = yield* sessionRow("s1");
        return { created, row };
      }),
    );
    expect(isShareCode(result.created.code)).toBe(true);
    expect(result.row.shareCode).toBe(result.created.code);
  });

  it("share.create в очереди (stream_url null) — можно", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", { state: "queued" });
        const rpc = yield* client;
        return yield* rpc["share.create"]({ sessionId: "s1" });
      }),
    );
    expect(isShareCode(result.code)).toBe(true);
  });

  it("сессия без stream_token — ShareUnavailable; watch: canShare false, unavailable old_session", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", { streamToken: null });
        const rpc = yield* client;
        const createFail = yield* Effect.flip(
          rpc["share.create"]({ sessionId: "s1" }),
        );
        const view = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.runHead,
        );
        return { createFail, view: Option.getOrThrow(view) };
      }),
    );
    expect(result.createFail._tag).toBe("ShareUnavailable");
    if (result.createFail._tag === "ShareUnavailable")
      expect(result.createFail.reason).toBe("old_session");
    expect(result.view.canShare).toBe(false);
    expect(result.view.unavailable).toBe("old_session");
    expect(result.view.keyboardShare).toBe("not_ready");
  });

  it("стрим готов, stream_protected false — watch: unavailable old_server", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", {
          streamUrl: "http://cg-session-s1:8080",
          streamProtected: false,
        });
        const rpc = yield* client;
        const createFail = yield* Effect.flip(
          rpc["share.create"]({ sessionId: "s1" }),
        );
        const view = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.runHead,
        );
        return { createFail, view: Option.getOrThrow(view) };
      }),
    );
    expect(result.createFail._tag).toBe("ShareUnavailable");
    if (result.createFail._tag === "ShareUnavailable")
      expect(result.createFail.reason).toBe("old_server");
    expect(result.view.canShare).toBe(false);
    expect(result.view.unavailable).toBe("old_server");
    expect(result.view.keyboardShare).toBe("old_server");
  });

  it("чужая сессия — SessionNotFound, гость чужой сессии — GuestNotFound без её id", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("foreign", { userId: bob.id });
        yield* newGuest("g-foreign", "foreign");
        const rpc = yield* client;
        const create = yield* Effect.flip(
          rpc["share.create"]({ sessionId: "foreign" }),
        );
        const revoke = yield* Effect.flip(
          rpc["share.revoke"]({ sessionId: "foreign" }),
        );
        const takeBack = yield* Effect.flip(
          rpc["share.takeBackInput"]({ sessionId: "foreign" }),
        );
        const setGuest = yield* Effect.flip(
          rpc["share.setGuest"]({
            guestId: "g-foreign",
            gamepad: true,
            keyboard: false,
            mouse: false,
          }),
        );
        const kick = yield* Effect.flip(
          rpc["share.kick"]({ guestId: "g-foreign" }),
        );
        const watch = yield* rpc["share.watch"]({ sessionId: "foreign" }).pipe(
          Stream.runCollect,
          Effect.flip,
        );
        return { create, revoke, takeBack, setGuest, kick, watch };
      }),
    );
    expect(result.create._tag).toBe("SessionNotFound");
    expect(result.revoke._tag).toBe("SessionNotFound");
    expect(result.takeBack._tag).toBe("SessionNotFound");
    // id чужой сессии в ошибке не раскрывается.
    expect(result.setGuest._tag).toBe("GuestNotFound");
    expect(result.kick._tag).toBe("GuestNotFound");
    expect(JSON.stringify(result.setGuest)).not.toContain("foreign");
    expect(JSON.stringify(result.kick)).not.toContain("foreign");
    expect(result.watch._tag).toBe("SessionNotFound");
  });

  it("завершённая сессия — SessionNotFound во всех share.*", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("ended", { state: "ended" });
        yield* newGuest("g-ended", "ended");
        const rpc = yield* client;
        const create = yield* Effect.flip(
          rpc["share.create"]({ sessionId: "ended" }),
        );
        const revoke = yield* Effect.flip(
          rpc["share.revoke"]({ sessionId: "ended" }),
        );
        const takeBack = yield* Effect.flip(
          rpc["share.takeBackInput"]({ sessionId: "ended" }),
        );
        const setGuest = yield* Effect.flip(
          rpc["share.setGuest"]({
            guestId: "g-ended",
            gamepad: true,
            keyboard: false,
            mouse: false,
          }),
        );
        const kick = yield* Effect.flip(
          rpc["share.kick"]({ guestId: "g-ended" }),
        );
        const watch = yield* rpc["share.watch"]({ sessionId: "ended" }).pipe(
          Stream.runCollect,
          Effect.flip,
        );
        return { create, revoke, takeBack, setGuest, kick, watch };
      }),
    );
    expect(result.create._tag).toBe("SessionNotFound");
    expect(result.revoke._tag).toBe("SessionNotFound");
    expect(result.takeBack._tag).toBe("SessionNotFound");
    expect(result.setGuest._tag).toBe("SessionNotFound");
    expect(result.kick._tag).toBe("SessionNotFound");
    expect(result.watch._tag).toBe("SessionNotFound");
  });

  it("setGuest gamepad: места 2, 3, 4 по порядку; четвёртому — NoFreeGamepad", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1");
        yield* newGuest("g1", "s1");
        yield* newGuest("g2", "s1");
        yield* newGuest("g3", "s1");
        yield* newGuest("g4", "s1");
        const rpc = yield* client;
        yield* rpc["share.setGuest"]({
          guestId: "g1",
          gamepad: true,
          keyboard: false,
          mouse: false,
        });
        yield* rpc["share.setGuest"]({
          guestId: "g2",
          gamepad: true,
          keyboard: false,
          mouse: false,
        });
        yield* rpc["share.setGuest"]({
          guestId: "g3",
          gamepad: true,
          keyboard: false,
          mouse: false,
        });
        const fourth = yield* Effect.flip(
          rpc["share.setGuest"]({
            guestId: "g4",
            gamepad: true,
            keyboard: false,
            mouse: false,
          }),
        );
        const guests = yield* guestRows("s1");
        return { fourth, slots: guests.map((g) => g.slot) };
      }),
    );
    expect(result.fourth._tag).toBe("NoFreeGamepad");
    expect(result.slots).toEqual([2, 3, 4, null]);
  });

  it("два параллельных setGuest на последнее место: одно место выдано, второй — NoFreeGamepad, место не задвоено", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1");
        yield* newGuest("g1", "s1", { slot: 2 });
        yield* newGuest("g2", "s1", { slot: 3 });
        yield* newGuest("g3", "s1");
        yield* newGuest("g4", "s1");
        const rpc = yield* client;
        const [a, b] = yield* Effect.all(
          [
            rpc["share.setGuest"]({
              guestId: "g3",
              gamepad: true,
              keyboard: false,
              mouse: false,
            }).pipe(Effect.result),
            rpc["share.setGuest"]({
              guestId: "g4",
              gamepad: true,
              keyboard: false,
              mouse: false,
            }).pipe(Effect.result),
          ],
          { concurrency: "unbounded" },
        );
        const guests = yield* guestRows("s1");
        return { a, b, slots: guests.map((g) => g.slot) };
      }),
    );
    const outcomes = [result.a, result.b];
    const oks = outcomes.filter(Result.isSuccess);
    const fails = outcomes.filter(Result.isFailure);
    expect(oks.length).toBe(1);
    expect(fails.length).toBe(1);
    expect(fails[0]?.failure._tag).toBe("NoFreeGamepad");
    // g1=2, g2=3 уже занято; ровно один из g3/g4 получил 4 — место не задвоено.
    expect(result.slots.filter((s) => s !== null).sort()).toEqual([2, 3, 4]);
  });

  it("setGuest mouse: true переносит мышь от прежнего гостя, его keyboard не трогает; gamepad и mouse вместе", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1");
        yield* newGuest("g1", "s1", { mkControl: true, kbControl: true });
        yield* newGuest("g2", "s1");
        const rpc = yield* client;
        yield* rpc["share.setGuest"]({
          guestId: "g2",
          gamepad: true,
          keyboard: false,
          mouse: true,
        });
        return yield* guestRows("s1");
      }),
    );
    expect(
      result.map((g) => ({
        id: g.id,
        slot: g.slot,
        mkControl: g.mkControl,
        kbControl: g.kbControl,
      })),
    ).toEqual([
      { id: "g1", slot: null, mkControl: false, kbControl: true },
      { id: "g2", slot: 2, mkControl: true, kbControl: false },
    ]);
  });

  it("setGuest keyboard: несколько гостей держат клавиатуру одновременно на сессии с общей клавиатурой; версия растёт на каждого", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", {
          streamUrl: "http://cg-session-s1:8080",
          streamProtected: true,
          streamSharedKeyboard: true,
        });
        yield* newGuest("g1", "s1");
        yield* newGuest("g2", "s1");
        const rpc = yield* client;
        yield* rpc["share.setGuest"]({
          guestId: "g1",
          gamepad: false,
          keyboard: true,
          mouse: false,
        });
        yield* rpc["share.setGuest"]({
          guestId: "g2",
          gamepad: false,
          keyboard: true,
          mouse: false,
        });
        const guests = yield* guestRows("s1");
        const session = yield* sessionRow("s1");
        return { guests, session };
      }),
    );
    expect(result.guests.map((g) => g.kbControl)).toEqual([true, true]);
    expect(result.guests.map((g) => g.mkControl)).toEqual([false, false]);
    expect(result.session.accessVersion).toBe(2);
  });

  it("setGuest keyboard: true без признака общей клавиатуры — KeyboardShareUnavailable, база не тронута; {keyboard:false, mouse:true} — ок", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", {
          streamUrl: "http://cg-session-s1:8080",
          streamProtected: true,
          streamSharedKeyboard: false,
        });
        yield* newGuest("g1", "s1");
        const rpc = yield* client;
        const failed = yield* Effect.flip(
          rpc["share.setGuest"]({
            guestId: "g1",
            gamepad: false,
            keyboard: true,
            mouse: false,
          }),
        );
        const afterFail = yield* guestRows("s1");
        yield* rpc["share.setGuest"]({
          guestId: "g1",
          gamepad: false,
          keyboard: false,
          mouse: true,
        });
        const afterOk = yield* guestRows("s1");
        return { failed, afterFail, afterOk };
      }),
    );
    expect(result.failed._tag).toBe("KeyboardShareUnavailable");
    expect(result.afterFail[0]?.kbControl).toBe(false);
    expect(result.afterFail[0]?.mkControl).toBe(false);
    expect(result.afterOk[0]?.kbControl).toBe(false);
    expect(result.afterOk[0]?.mkControl).toBe(true);
  });

  it("setGuest keyboard: true у гостя, уже держащего клавиатуру (kb_control=true), без признака общей клавиатуры — ок (F2); у гостя без клавиатуры в тот же момент — всё ещё KeyboardShareUnavailable", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", {
          streamUrl: "http://cg-session-s1:8080",
          streamProtected: true,
          streamSharedKeyboard: false,
        });
        // g1 держит клавиатуру с момента до того, как агент откатился на
        // старый образ без общей клавиатуры (stream_shared_keyboard: false).
        yield* newGuest("g1", "s1", { kbControl: true });
        yield* newGuest("g2", "s1");
        const rpc = yield* client;
        yield* rpc["share.setGuest"]({
          guestId: "g1",
          gamepad: true,
          keyboard: true,
          mouse: true,
        });
        const afterG1 = yield* guestRows("s1");
        const failedG2 = yield* Effect.flip(
          rpc["share.setGuest"]({
            guestId: "g2",
            gamepad: false,
            keyboard: true,
            mouse: false,
          }),
        );
        return { afterG1, failedG2 };
      }),
    );
    const g1 = result.afterG1.find((g) => g.id === "g1");
    expect(g1?.kbControl).toBe(true);
    expect(g1?.mkControl).toBe(true);
    expect(g1?.slot).not.toBeNull();
    expect(result.failedG2._tag).toBe("KeyboardShareUnavailable");
  });

  it("ownerView.keyboardShare: not_ready до стрима, old_server без метки, ok с меткой", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1");
        const db = yield* Db;
        const rpc = yield* client;
        const notReady = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.runHead,
        );
        yield* db
          .update(sessions)
          .set({
            streamUrl: "http://cg-session-s1:8080",
            streamProtected: true,
          })
          .where(eq(sessions.id, "s1"));
        const oldServer = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.runHead,
        );
        yield* db
          .update(sessions)
          .set({ streamSharedKeyboard: true })
          .where(eq(sessions.id, "s1"));
        const ok = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.runHead,
        );
        return {
          notReady: Option.getOrThrow(notReady),
          oldServer: Option.getOrThrow(oldServer),
          ok: Option.getOrThrow(ok),
        };
      }),
    );
    expect(result.notReady.keyboardShare).toBe("not_ready");
    expect(result.oldServer.keyboardShare).toBe("old_server");
    expect(result.ok.keyboardShare).toBe("ok");
  });

  it("kick: kicked_at, место, mk и kb сняты, гость пропал из watch", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1");
        yield* newGuest("g1", "s1", {
          slot: 2,
          mkControl: true,
          kbControl: true,
        });
        const rpc = yield* client;
        const before = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.runHead,
        );
        yield* rpc["share.kick"]({ guestId: "g1" });
        const [row] = yield* guestRows("s1");
        const after = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.runHead,
        );
        return {
          before: Option.getOrThrow(before),
          row: row!,
          after: Option.getOrThrow(after),
        };
      }),
    );
    expect(result.before.guests.map((g) => g.id)).toEqual(["g1"]);
    expect(result.row.kickedAt).not.toBeNull();
    expect(result.row.slot).toBeNull();
    expect(result.row.mkControl).toBe(false);
    expect(result.row.kbControl).toBe(false);
    expect(result.after.guests).toEqual([]);
  });

  it("revoke: share_code null, все гости выгнаны, версия +1, mk и kb сняты", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1");
        const rpc = yield* client;
        yield* rpc["share.create"]({ sessionId: "s1" }); // access_version → 1
        yield* newGuest("g1", "s1", { slot: 2, kbControl: true });
        yield* newGuest("g2", "s1", {
          slot: 3,
          mkControl: true,
          kbControl: true,
        });
        yield* rpc["share.revoke"]({ sessionId: "s1" });
        const session = yield* sessionRow("s1");
        const guests = yield* guestRows("s1");
        return { session, guests };
      }),
    );
    expect(result.session.shareCode).toBeNull();
    expect(result.session.accessVersion).toBe(2);
    for (const g of result.guests) {
      expect(g.kickedAt).not.toBeNull();
      expect(g.slot).toBeNull();
      expect(g.mkControl).toBe(false);
      expect(g.kbControl).toBe(false);
    }
  });

  it("takeBackInput снимает mouse у всех, keyboard (kb_control) не трогает", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1");
        yield* newGuest("g1", "s1", { mkControl: true, kbControl: true });
        yield* newGuest("g2", "s1");
        const rpc = yield* client;
        yield* rpc["share.takeBackInput"]({ sessionId: "s1" });
        const guests = yield* guestRows("s1");
        const session = yield* sessionRow("s1");
        return { guests, session };
      }),
    );
    expect(result.guests.every((g) => g.mkControl === false)).toBe(true);
    expect(result.guests.find((g) => g.id === "g1")?.kbControl).toBe(true);
    expect(result.guests.find((g) => g.id === "g2")?.kbControl).toBe(false);
    expect(result.session.accessVersion).toBe(1);
  });

  it("watch: online по last_seen_at моложе 15 с; pending по версиям; новое значение после входа гостя", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", { accessAppliedVersion: 0 });
        const db = yield* Db;
        const rpc = yield* client;

        const notPending = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.take(1),
          Stream.runHead,
        );
        yield* db
          .update(sessions)
          .set({ accessAppliedVersion: null })
          .where(eq(sessions.id, "s1"));
        const pendingNull = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.take(1),
          Stream.runHead,
        );
        yield* db
          .update(sessions)
          .set({ accessVersion: 3, accessAppliedVersion: 2 })
          .where(eq(sessions.id, "s1"));
        const pendingBehind = yield* rpc["share.watch"]({
          sessionId: "s1",
        }).pipe(Stream.take(1), Stream.runHead);

        yield* newGuest("fresh", "s1", { lastSeenAt: new Date() });
        yield* newGuest("stale", "s1", {
          lastSeenAt: new Date(Date.now() - 20_000),
        });
        yield* newGuest("never", "s1", { lastSeenAt: null });
        const onlineView = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.take(1),
          Stream.runHead,
        );

        // Живая подписка видит вход следующего гостя без повторного вызова.
        const first = yield* Deferred.make<void>();
        const fiber = yield* rpc["share.watch"]({ sessionId: "s1" }).pipe(
          Stream.tap(() => Deferred.succeed(first, undefined)),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(first);
        yield* newGuest("late", "s1", {});
        const liveViews = yield* Fiber.join(fiber).pipe(
          Effect.timeout("5 seconds"),
        );

        return {
          notPending: Option.getOrThrow(notPending),
          pendingNull: Option.getOrThrow(pendingNull),
          pendingBehind: Option.getOrThrow(pendingBehind),
          onlineView: Option.getOrThrow(onlineView),
          liveViews: Array.from(liveViews),
        };
      }),
    );
    expect(result.notPending.pending).toBe(false);
    expect(result.pendingNull.pending).toBe(true);
    expect(result.pendingBehind.pending).toBe(true);

    const onlineById = Object.fromEntries(
      result.onlineView.guests.map((g) => [g.id, g.online]),
    );
    expect(onlineById.fresh).toBe(true);
    expect(onlineById.stale).toBe(false);
    expect(onlineById.never).toBe(false);

    expect(result.liveViews.length).toBe(2);
    expect(result.liveViews[1]?.guests.some((g) => g.id === "late")).toBe(true);
  });
});
