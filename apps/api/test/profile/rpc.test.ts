// Группа `profile.*`: входы на устройствах и удаление аккаунта со всеми данными.
import { describe, expect, it } from "bun:test";
import {
  Db,
  epicAccounts,
  epicRevocations,
  games,
  installJobs,
  playSegments,
  profileDeletions,
  session,
  sessions,
  user,
  verification,
  workers,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type AuthMiddleware,
  type CurrentUserShape,
  ProfileRpcs,
} from "@cg/rpc";
import { eq, sql } from "drizzle-orm";
import { Effect, Layer, Option, References, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { AppConfig, type AppConfigValues } from "../../src/config";
import { type Mail, MailError, Mailer } from "../../src/mail/Mailer";
import { ProfileRpcHandlers } from "../../src/profile/rpc";

const player: CurrentUserShape = {
  id: "u1",
  name: "Игрок",
  image: null,
  role: "player",
  steamId: null,
  email: "u1@example.test",
  emailVerified: true,
};

type Outbox = { readonly mails: Mail[]; down: boolean };

const run = <A, E>(
  body: (
    outbox: Outbox,
  ) => Effect.Effect<
    A,
    E,
    AuthMiddleware | Db | Layer.Success<typeof ProfileRpcHandlers> | Scope.Scope
  >,
  current: CurrentUserShape = player,
) => {
  const outbox: Outbox = { mails: [], down: false };
  const env = Layer.mergeAll(ProfileRpcHandlers, RpcMiddlewares).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(BetterAuth, {
          handler: async () => new Response(""),
          currentUser: () => Effect.succeed(Option.some(current)),
        }),
        Layer.succeed(Mailer, {
          send: (mail) =>
            outbox.down
              ? Effect.fail(new MailError({ reason: "down" }))
              : Effect.sync(() => void outbox.mails.push(mail)),
        }),
        // Из конфига группа читает только витрины.
        Layer.succeed(AppConfig, {
          brandHosts: new Map(),
        } as unknown as AppConfigValues),
      ),
    ),
    Layer.provideMerge(DbTest),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* insertUser(player.id);
      yield* insertUser("u2");
      return yield* body(outbox);
    }).pipe(
      Effect.scoped,
      Effect.provide(env),
      Effect.provideService(References.MinimumLogLevel, "None"),
    ) as Effect.Effect<A, E>,
  );
};

const client = RpcTest.makeClient(ProfileRpcs);
const insertUser = (id: string) =>
  Db.use((db) =>
    db.insert(user).values({ id, name: id, email: `${id}@example.test` }),
  );

const signedIn = (id: string, userId: string, daysAgo: number) =>
  Db.use((db) =>
    db.insert(session).values({
      id,
      token: `token${id}`,
      userId,
      expiresAt: new Date(Date.now() + 86_400_000),
      updatedAt: new Date(Date.now() - daysAgo * 86_400_000),
      userAgent: "UA",
      ipAddress: "",
    }),
  );
const as = (id: string) => ({
  headers: { cookie: `better-auth.session_token=token${id}.signature` },
});
const sessionIds = Db.use((db) =>
  db.select({ id: session.id }).from(session).orderBy(session.id),
).pipe(Effect.map((rows) => rows.map((row) => row.id)));
const userIds = Db.use((db) =>
  db.select({ id: user.id }).from(user).orderBy(user.id),
).pipe(Effect.map((rows) => rows.map((row) => row.id)));

const codeOf = (outbox: Outbox) =>
  outbox.mails.at(-1)?.text.match(/\b\d{6}\b/)?.[0] ?? "";

const insertGame = Db.use((db) =>
  db.insert(games).values({ appId: 570, name: "Dota 2" }),
);

describe("devices", () => {
  it("lists only own logins without tokens, the current one first", () =>
    run(() =>
      Effect.gen(function* () {
        yield* signedIn("a", "u1", 0);
        yield* signedIn("b", "u1", 3);
        yield* signedIn("x", "u2", 0);
        const view = yield* (yield* client)["profile.get"](undefined, as("b"));
        expect(view.devices.map(({ id, current }) => [id, current])).toEqual([
          ["b", true],
          ["a", false],
        ]);
        expect(view.devices[0]?.ipAddress).toBeNull();
        expect(JSON.stringify(view)).not.toContain("tokena");
      }),
    ));

  it("signs out one own device and never a stranger's", () =>
    run(() =>
      Effect.gen(function* () {
        yield* signedIn("a", "u1", 0);
        yield* signedIn("b", "u1", 0);
        yield* signedIn("x", "u2", 0);
        const rpc = yield* client;
        yield* rpc["profile.signOutDevice"]({ id: "b" }, as("a"));
        yield* rpc["profile.signOutDevice"]({ id: "x" }, as("a"));
        expect(yield* sessionIds).toEqual(["a", "x"]);
      }),
    ));

  it("signs out everywhere except here", () =>
    run(() =>
      Effect.gen(function* () {
        yield* signedIn("a", "u1", 0);
        yield* signedIn("b", "u1", 0);
        yield* signedIn("c", "u1", 0);
        yield* signedIn("x", "u2", 0);
        yield* (yield* client)["profile.signOutOthers"](undefined, as("a"));
        expect(yield* sessionIds).toEqual(["a", "x"]);
      }),
    ));
});

describe("account deletion", () => {
  it("erases the player with history, queues Epic and the profile, keeps the others", () =>
    run((outbox) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertGame;
        yield* signedIn("a", "u1", 0);
        yield* db.insert(workers).values({ id: "w1", publicIp: "", slots: 1 });
        yield* db.insert(installJobs).values({
          id: "job",
          appId: 570,
          userId: "u1",
          state: "done",
          workerId: "w1",
        });
        // u2 ждал игру, которую ставил u1.
        yield* db.insert(sessions).values([
          { id: "s1", userId: "u1", appId: 570, state: "ended" },
          {
            id: "s2",
            userId: "u2",
            appId: 570,
            state: "ended",
            installJobId: "job",
          },
        ]);
        yield* db.insert(playSegments).values({
          sessionId: "s1",
          userId: "u1",
          appId: 570,
          billable: true,
          open: false,
        });
        yield* db.insert(epicAccounts).values({
          userId: "u1",
          accountId: "epic1",
          displayName: "P",
          sealed: "sealed",
          refreshExpiresAt: new Date("2099-01-01"),
        });

        const rpc = yield* client;
        expect(yield* rpc["profile.requestDeletion"]()).toBe("code");
        yield* rpc["profile.delete"]({ confirmation: ` ${codeOf(outbox)} ` });

        expect(yield* userIds).toEqual(["u2"]);
        expect(yield* sessionIds).toEqual([]);
        expect(
          yield* db
            .select({ id: sessions.id, job: sessions.installJobId })
            .from(sessions),
        ).toEqual([{ id: "s2", job: null }]);
        expect(yield* db.select().from(playSegments)).toEqual([]);
        expect(yield* db.select().from(verification)).toEqual([]);
        expect(
          yield* db
            .select({
              userId: epicRevocations.userId,
              sealed: epicRevocations.sealed,
            })
            .from(epicRevocations),
        ).toEqual([{ userId: "u1", sealed: "sealed" }]);
        expect(
          (yield* db.select().from(profileDeletions)).map((row) => row.userId),
        ).toEqual(["u1"]);
      }),
    ));

  it("three wrong codes burn the right one", () =>
    run((outbox) =>
      Effect.gen(function* () {
        const rpc = yield* client;
        yield* rpc["profile.requestDeletion"]();
        const code = codeOf(outbox);
        const wrong = code === "000000" ? "111111" : "000000";
        const attempt = (confirmation: string) =>
          rpc["profile.delete"]({ confirmation }).pipe(
            Effect.flip,
            Effect.map((error) => "reason" in error && error.reason),
          );
        for (let i = 0; i < 3; i++) expect(yield* attempt(wrong)).toBe("wrong");
        expect(yield* attempt(code)).toBe("expired");
        expect(yield* userIds).toEqual(["u1", "u2"]);
      }),
    ));

  it("an old code does not work, and a repeated request does not send a second mail", () =>
    run((outbox) =>
      Effect.gen(function* () {
        const rpc = yield* client;
        yield* rpc["profile.requestDeletion"]();
        expect(yield* rpc["profile.requestDeletion"]()).toBe("code");
        expect(outbox.mails).toHaveLength(1);
        yield* Db.use((db) =>
          db.update(verification).set({ expiresAt: new Date(0) }),
        );
        const error = yield* rpc["profile.delete"]({
          confirmation: codeOf(outbox),
        }).pipe(Effect.flip);
        expect(error).toMatchObject({ reason: "expired" });
      }),
    ));

  it("a failed mail is reported and does not block the next request", () =>
    run((outbox) =>
      Effect.gen(function* () {
        const rpc = yield* client;
        outbox.down = true;
        const error = yield* rpc["profile.requestDeletion"]().pipe(Effect.flip);
        expect(error._tag).toBe("DeletionMailFailed");
        outbox.down = false;
        yield* rpc["profile.requestDeletion"]();
        expect(outbox.mails).toHaveLength(1);
      }),
    ));

  it("without a real mail the player types the word", () =>
    run(
      (outbox) =>
        Effect.gen(function* () {
          const rpc = yield* client;
          expect(yield* rpc["profile.requestDeletion"]()).toBe("word");
          expect(outbox.mails).toEqual([]);
          const error = yield* rpc["profile.delete"]({
            confirmation: "да",
          }).pipe(Effect.flip);
          expect(error).toMatchObject({ reason: "wrong" });
          yield* rpc["profile.delete"]({ confirmation: "Удалить" });
          expect(yield* userIds).toEqual(["u2"]);
        }),
      { ...player, email: null },
    ));

  it("refuses while a game runs, its slot is still held or an install runs", () =>
    run((outbox) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const rpc = yield* client;
        yield* insertGame;
        yield* db.insert(workers).values({ id: "w1", publicIp: "", slots: 1 });
        yield* rpc["profile.requestDeletion"]();
        const refusal = rpc["profile.delete"]({
          confirmation: codeOf(outbox),
        }).pipe(Effect.flip);

        yield* db
          .insert(sessions)
          .values({ id: "s1", userId: "u1", appId: 570, state: "queued" });
        expect(yield* refusal).toMatchObject({
          _tag: "DeletionBlocked",
          reason: "session",
        });
        // Игра закончилась, но агент ещё выгружает профиль.
        yield* db
          .update(sessions)
          .set({ state: "ended", workerId: "w1", slot: 0 })
          .where(eq(sessions.id, "s1"));
        expect(yield* refusal).toMatchObject({ reason: "session" });
        yield* db.update(sessions).set({ slotReleasedAt: new Date() });

        yield* db.insert(installJobs).values({
          id: "job",
          appId: 570,
          userId: "u1",
          state: "running",
          workerId: "w1",
        });
        expect(yield* refusal).toMatchObject({ reason: "install" });
        expect(
          yield* rpc["profile.requestDeletion"]().pipe(Effect.flip),
        ).toMatchObject({
          reason: "install",
        });

        yield* db.update(installJobs).set({ state: "done" });
        yield* rpc["profile.delete"]({ confirmation: codeOf(outbox) });
        expect(yield* userIds).toEqual(["u2"]);
      }),
    ));

  // Новая таблица с ссылкой без каскада уронила бы удаление аккаунта только на проде.
  it("every reference on the way from a user is cascaded, nulled or handled here", () =>
    run(() =>
      Effect.gen(function* () {
        const db = yield* Db;
        const rows = yield* db.execute<{ child: string; parent: string }>(sql`
          select conrelid::regclass::text as child, confrelid::regclass::text as parent
          from pg_constraint
          where contype = 'f' and confdeltype not in ('c', 'n')
            and confrelid in ('"user"'::regclass, 'sessions'::regclass, 'install_jobs'::regclass)
          order by 1, 2`);
        expect(rows.rows).toEqual([
          { child: "play_segments", parent: '"user"' },
          { child: "sessions", parent: "install_jobs" },
        ]);
      }),
    ));
});
