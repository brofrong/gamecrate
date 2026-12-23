// Сторона гостя «Ссылки на сессию»: HTTP `GET /api/share/:code` и `POST .../join` (`ShareRoute`)
// на реальном Bun-сервере, как в `session/streamProxy.test.ts`, и RPC `share.watchGuest`/
// `share.guestHeartbeat` через `RpcTest.makeClient`.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  achievementFacts,
  Db,
  games,
  sessionGuests,
  sessions,
  sha256Hex,
  user,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type CurrentUserShape,
  GUEST_COOKIE,
  ShareGuestRpcs,
  SHARE_CODE_ALPHABET,
  SHARE_CODE_LENGTH,
} from "@cg/rpc";
import { BunHttpServer } from "@effect/platform-bun";
import { eq } from "drizzle-orm";
import {
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Redacted,
  type Scope,
  Stream,
} from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { RpcTest } from "effect/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import { AppConfig } from "../../src/config";
import { SessionEvents } from "../../src/session/SessionEvents";
import { ShareGuestRpcHandlers } from "../../src/share/rpc";
import {
  SHARE_JOIN_LIMIT,
  SHARE_MISS_LIMIT,
} from "../../src/share/missLimiter";
import { ShareRoute } from "../../src/share/routes";
import * as ShareRepo from "../../src/share/ShareRepo";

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

/** alice и bob в базе, игра Hades (10) — как в `share/rpc.test.ts`. */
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

/** Сессия без похода через `session.start` — как в `share/rpc.test.ts`. */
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

/** Гость сессии с настоящим секретом (его sha256 — в базе) — для cookie-сценариев. */
const newGuestRow = (
  id: string,
  sessionId: string,
  secret: string,
  values: Partial<typeof sessionGuests.$inferInsert> = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(sessionGuests).values({
      id,
      sessionId,
      name: "Гость",
      secretHash: sha256Hex(secret),
      streamToken: `guest-tok-${id}`,
      ...values,
    });
  });

const guestCookie = (guestId: string, secret: string) =>
  `${GUEST_COOKIE}=${guestId}.${secret}`;

const sessionRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select().from(sessions).where(eq(sessions.id, id));
    if (row === undefined) return yield* Effect.die(`no session ${id}`);
    return row;
  });

const guestRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(sessionGuests)
      .where(eq(sessionGuests.id, id));
    if (row === undefined) return yield* Effect.die(`no guest ${id}`);
    return row;
  });

const guestRows = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(sessionGuests)
      .where(eq(sessionGuests.sessionId, sessionId));
  });

describe("share guest http", () => {
  const publicOrigin = "http://localhost:3000";
  const allowedOrigin = "http://localhost:5173";

  /** Better Auth-заглушка: пользователь по cookie `sid=<имя>` — как `session/streamProxy.test.ts`. */
  const users: Record<string, CurrentUserShape> = {
    "sid=alice": alice,
    "sid=bob": bob,
  };
  const fakeAuth = Layer.succeed(BetterAuth, {
    handler: async () => new Response(""),
    currentUser: (headers) =>
      Effect.succeed(
        Option.fromNullishOr(
          Object.entries(users).find(([cookie]) =>
            (headers["cookie"] ?? "").split(/;\s*/).includes(cookie),
          )?.[1],
        ),
      ),
  });

  const testConfig = Layer.succeed(AppConfig, {
    port: 0,
    publicUrl: `${publicOrigin}/app`,
    databaseUrl: Redacted.make("postgres://unused"),
    steamApiKey: Redacted.make("unused"),
    authSecret: Redacted.make("unused"),
    pocketIdUrl: "https://sso.example.invalid",
    pocketIdClientId: "unused",
    pocketIdClientSecret: Redacted.make("unused"),
    pocketIdAdminGroup: "cloud_gaming_admins",
    allowedOrigins: [allowedOrigin],
    brandHosts: new Map(),
    oauthHosts: {
      google: new Set(["localhost"]),
      yandex: new Set(["localhost"]),
      pocketId: new Set(["localhost"]),
      telegram: new Set(["localhost"]),
    },
    orchestratorRelayUrl: "http://cg-orchestrator:3002",
    relaySecret: Redacted.make("test-relay-secret-test-relay-secret-0001"),
    webDistDir: "unused",
    ownGamesDir: "unused",
    smtpUrl: Redacted.make("log://"),
    mailFrom: "GameCrate <test@example.com>",
    google: Option.none(),
    yandex: Option.none(),
    telegram: Option.none(),
  });

  let runtime: ManagedRuntime.ManagedRuntime<
    HttpServer.HttpServer | Db,
    unknown
  >;
  let port: number;
  let sessionSeq = 0;
  let codeSeq = 0;
  let userSeq = 0;

  /** Свежий (`sid`, `code`) на каждый вызов — тесты делят одну базу, но свои сессии. */
  const nextSession = () => `s-${sessionSeq++}`;
  /** Свой действующий код (6 символов `SHARE_CODE_ALPHABET`) на каждый вызов. */
  const nextCode = () => {
    let n = codeSeq++;
    let code = "";
    for (let i = 0; i < SHARE_CODE_LENGTH; i++) {
      code = SHARE_CODE_ALPHABET[n % SHARE_CODE_ALPHABET.length] + code;
      n = Math.floor(n / SHARE_CODE_ALPHABET.length);
    }
    return code;
  };

  /**
   * Свой владелец на каждый вызов: `sessions_active_user_idx` разрешает одну незавершённую сессию
   * на пользователя, а база общая на блок. Где владелец важен («вошедший владелец») — `alice.id`.
   */
  const newOwner = () =>
    Effect.gen(function* () {
      const db = yield* Db;
      const id = `u-owner-${userSeq++}`;
      yield* db
        .insert(user)
        .values({ id, name: id, email: `${id}@example.test` });
      return id;
    });

  beforeAll(async () => {
    runtime = ManagedRuntime.make(
      HttpRouter.serve(ShareRoute, {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
        Layer.provideMerge(Layer.mergeAll(fakeAuth, testConfig, DbTest)),
        Layer.provideMerge(
          BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }),
        ),
      ),
    );
    const address = await runtime.runPromise(
      HttpServer.HttpServer.useSync((server) => server.address),
    );
    if (!("port" in address)) throw new Error("expected a TCP address");
    port = address.port;
    await runtime.runPromise(seed);
  });

  afterAll(async () => {
    await runtime.dispose();
  });

  const url = (path: string) => `http://127.0.0.1:${port}${path}`;
  const run = <A, E>(effect: Effect.Effect<A, E, Db>) =>
    runtime.runPromise(effect);

  const get = (code: string, headers: Record<string, string> = {}) =>
    fetch(url(`/api/share/${code}`), { headers });
  const join = (
    code: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(url(`/api/share/${code}/join`), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

  it("GET неизвестного и кривого кода — revoked, game null", async () => {
    const unknown = await get("zzzzzz");
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual({
      state: "revoked",
      game: null,
      joined: false,
    });

    const malformed = await get("not-a-code!!");
    expect(malformed.status).toBe(200);
    expect(await malformed.json()).toEqual({
      state: "revoked",
      game: null,
      joined: false,
    });
  });

  it("код в другом регистре и с пробелами по краям — та же ссылка", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));

    const response = await get(encodeURIComponent(` ${code.toUpperCase()} `));
    expect(((await response.json()) as { state: string }).state).toBe("ok");
  });

  it(`${SHARE_MISS_LIMIT} промахов с одного адреса — дальше «не действует» даже на верный код; другой адрес — как обычно`, async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));
    const guesser = { "x-real-ip": "203.0.113.7" };

    for (let i = 0; i < SHARE_MISS_LIMIT; i++) await get("zzzzzz", guesser);
    const hit = await get(code, guesser);
    expect(((await hit.json()) as { state: string }).state).toBe("revoked");
    const joined = await join(code, {}, { ...guesser, origin: publicOrigin });
    expect(joined.status).toBe(409);
    expect(joined.headers.get("set-cookie")).toBeNull();

    const other = await get(code, { "x-real-ip": "203.0.113.8" });
    expect(((await other.json()) as { state: string }).state).toBe("ok");
  });

  it("GET действующей — ok с title и cover, в ответе нет userId, email, имени владельца", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));

    const response = await get(code);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["game", "joined", "state"]);
    expect(body.state).toBe("ok");
    expect(body.joined).toBe(false);
    expect(body.game).toEqual({
      title: "Hades",
      cover:
        "https://cdn.cloudflare.steamstatic.com/steam/apps/10/library_600x900_2x.jpg",
    });
  });

  it("GET после конца сессии — ended", async () => {
    const sid = nextSession();
    const code = nextCode();
    await run(newSession(sid, { shareCode: code, state: "ended" }));

    const response = await get(code);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.state).toBe("ended");
    expect(body.joined).toBe(false);
  });

  it("join: Set-Cookie cg_guest=<id>.<секрет>; ...; в базе sha256 секрета, самого секрета нет; access_version +1", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(
      newSession(sid, { shareCode: code, accessVersion: 0, userId: ownerId }),
    );

    const response = await join(
      code,
      { name: "Vasya" },
      { origin: publicOrigin },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sessionId: sid });

    const setCookie = response.headers.get("set-cookie");
    const match = /^cg_guest=([^.]+)\.([^;]+); (.+)$/.exec(setCookie ?? "");
    expect(match).not.toBeNull();
    const [, guestId, secret, attrs] = match!;
    expect(attrs).toBe(
      "HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=15552000",
    );

    const row = await run(guestRow(guestId!));
    expect(row.name).toBe("Vasya");
    expect(row.secretHash).toBe(sha256Hex(secret!));
    expect(row.secretHash).not.toBe(secret);

    const session = await run(sessionRow(sid));
    expect(session.accessVersion).toBe(1);
  });

  it("пустое имя — «Гость 1», затем «Гость 2»; имя длиннее 24 обрезается до 24", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));

    const first = await join(code, {}, { origin: publicOrigin });
    const firstCookie = /^cg_guest=([^.]+)\./.exec(
      first.headers.get("set-cookie") ?? "",
    );
    const firstRow = await run(guestRow(firstCookie![1]!));
    expect(firstRow.name).toBe("Гость 1");

    const second = await join(code, { name: "" }, { origin: publicOrigin });
    const secondCookie = /^cg_guest=([^.]+)\./.exec(
      second.headers.get("set-cookie") ?? "",
    );
    const secondRow = await run(guestRow(secondCookie![1]!));
    expect(secondRow.name).toBe("Гость 2");

    const longName = "A".repeat(30);
    const third = await join(
      code,
      { name: longName },
      { origin: publicOrigin },
    );
    const thirdCookie = /^cg_guest=([^.]+)\./.exec(
      third.headers.get("set-cookie") ?? "",
    );
    const thirdRow = await run(guestRow(thirdCookie![1]!));
    expect(thirdRow.name).toBe("A".repeat(24));
  });

  it("60 разных гостей подряд по одной ссылке — все 200, разные guestId, GET для нового — ok", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));

    // Лимитёр новых гостей считает по адресу — 60 гостей с одного адреса упёрлись бы в него,
    // поэтому у каждого свой x-real-ip.
    const guestIds = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const response = await join(
        code,
        {},
        {
          origin: publicOrigin,
          "x-real-ip": `203.0.114.${i}`,
        },
      );
      expect(response.status).toBe(200);
      const setCookie = response.headers.get("set-cookie");
      const match = /^cg_guest=([^.]+)\./.exec(setCookie ?? "");
      expect(match).not.toBeNull();
      guestIds.add(match![1]!);
    }
    expect(guestIds.size).toBe(60);

    const fresh = await get(code);
    expect(((await fresh.json()) as { state: string }).state).toBe("ok");
  });

  it(`${SHARE_JOIN_LIMIT}+1-й новый гость с одного адреса за окно — 429 busy, строка не создаётся; другой адрес входит как обычно; гость с живой cookie того же адреса перезаходит, пока лимит исчерпан`, async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));
    const flooder = "203.0.113.42";

    let guestIdSecret: { id: string; secret: string } | undefined;
    for (let i = 0; i < SHARE_JOIN_LIMIT; i++) {
      const response = await join(
        code,
        {},
        {
          origin: publicOrigin,
          "x-real-ip": flooder,
        },
      );
      expect(response.status).toBe(200);
      if (i === 0) {
        const setCookie = response.headers.get("set-cookie")!;
        const match = /^cg_guest=([^.]+)\.([^;]+);/.exec(setCookie)!;
        guestIdSecret = { id: match[1]!, secret: match[2]! };
      }
    }

    const blocked = await join(
      code,
      {},
      {
        origin: publicOrigin,
        "x-real-ip": flooder,
      },
    );
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ state: "busy" });
    expect(blocked.headers.get("set-cookie")).toBeNull();
    const rowsAfterBlocked = await run(guestRows(sid));
    expect(rowsAfterBlocked.length).toBe(SHARE_JOIN_LIMIT);

    const otherIp = await join(
      code,
      {},
      {
        origin: publicOrigin,
        "x-real-ip": "203.0.113.43",
      },
    );
    expect(otherIp.status).toBe(200);

    const rejoin = await join(
      code,
      {},
      {
        origin: publicOrigin,
        "x-real-ip": flooder,
        cookie: guestCookie(guestIdSecret!.id, guestIdSecret!.secret),
      },
    );
    expect(rejoin.status).toBe(200);
    expect(await run(guestRows(sid))).toHaveLength(SHARE_JOIN_LIMIT + 1);
  });

  it("join без Origin или с чужим Origin — 403", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));

    const noOrigin = await join(code, {});
    expect(noOrigin.status).toBe(403);
    expect(await noOrigin.text()).toBe("Forbidden origin");

    const foreignOrigin = await join(
      code,
      {},
      { origin: "https://evil.example" },
    );
    expect(foreignOrigin.status).toBe(403);
  });

  it("повторный join с живой cookie этой сессии — тот же sessionId, новой строки нет", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));

    const first = await join(code, { name: "Vasya" }, { origin: publicOrigin });
    const cookie = first.headers.get("set-cookie")!;
    const [, guestId, secret] = /^cg_guest=([^.]+)\.([^;]+);/.exec(cookie)!;

    const second = await join(
      code,
      {},
      { origin: publicOrigin, cookie: guestCookie(guestId!, secret!) },
    );
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ sessionId: sid });

    const rows = await run(guestRows(sid));
    expect(rows.length).toBe(1);
  });

  it("выгнанный с cookie: GET kicked, join 403", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));
    await run(
      newGuestRow("g-kicked", sid, "kicked-secret", { kickedAt: new Date() }),
    );
    const cookie = guestCookie("g-kicked", "kicked-secret");

    const getResponse = await get(code, { cookie });
    expect(await getResponse.json()).toEqual({
      state: "kicked",
      game: { title: "Hades", cover: expect.any(String) },
      joined: true,
    });

    const joinResponse = await join(code, {}, { origin: publicOrigin, cookie });
    expect(joinResponse.status).toBe(403);
    expect(await joinResponse.json()).toEqual({ state: "kicked" });
  });

  it("вошедший на сайт не владелец: GET ok без ownerSessionId, join выдаёт cookie гостя", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));

    const getResponse = await get(code, { cookie: "sid=bob" });
    const body = (await getResponse.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["game", "joined", "state"]);
    expect(body.state).toBe("ok");

    const joinResponse = await join(
      code,
      {},
      { origin: publicOrigin, cookie: "sid=bob" },
    );
    expect(joinResponse.status).toBe(200);
    expect(joinResponse.headers.get("set-cookie")).toMatch(/^cg_guest=/);
  });

  it("вошедший владелец: GET с ownerSessionId", async () => {
    const sid = nextSession();
    const code = nextCode();
    await run(newSession(sid, { shareCode: code }));

    const getResponse = await get(code, { cookie: "sid=alice" });
    const body = (await getResponse.json()) as Record<string, unknown>;
    expect(body.ownerSessionId).toBe(sid);
  });

  const cookieOf = (response: Response) =>
    (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const guestIdOf = (cookie: string) =>
    /^cg_guest=([^.]+)\./.exec(cookie)?.[1] ?? "";
  const doneOf = (userId: string) =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const rows = yield* db
          .select({ item: achievementFacts.item })
          .from(achievementFacts)
          .where(eq(achievementFacts.userId, userId));
        return rows.map(({ item }) => item).toSorted();
      }),
    );

  /** Новая игра нового хозяина, гость входит с этими cookie. */
  const visit = async (cookie = "") => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));
    const joined = cookieOf(
      await join(code, {}, { origin: publicOrigin, cookie }),
    );
    const { friendKey } = await run(guestRow(guestIdOf(joined)));
    return { cookie: joined, friendKey, ownerId, code };
  };

  it("друг: тот же браузер в другой игре — та же метка, чужой и поддельный — другая", async () => {
    const first = await visit();
    const second = await visit(first.cookie);
    const third = await visit(second.cookie);
    expect(first.friendKey).not.toBeNull();
    expect([second.friendKey, third.friendKey]).toEqual([
      first.friendKey,
      first.friendKey,
    ]);
    expect((await visit()).friendKey).not.toBe(first.friendKey);
    expect((await visit(`${first.cookie}x`)).friendKey).not.toBe(
      first.friendKey,
    );
  });

  it("друг: вошедший узнаётся по аккаунту в любом браузере, сам id в метке не виден", async () => {
    const pc = await visit("sid=bob");
    const phone = await visit("sid=bob");
    expect(phone.friendKey).toBe(pc.friendKey);
    expect(pc.friendKey).not.toContain(bob.id);
    expect(await doneOf(bob.id)).toEqual(["guest-visit"]);
  });

  it("хозяин у себя — не друг и не гость; открыл свою ссылку — отметка", async () => {
    const sid = nextSession();
    const code = nextCode();
    const ownerId = await run(newOwner());
    await run(newSession(sid, { shareCode: code, userId: ownerId }));
    users["sid=owner"] = player(ownerId);
    await get(code);
    await get(code, { cookie: "sid=bob" });
    expect(await doneOf(ownerId)).toEqual([]);
    await get(code, { cookie: "sid=owner" });
    const joined = await join(
      code,
      {},
      { origin: publicOrigin, cookie: "sid=owner" },
    );
    const row = await run(guestRow(guestIdOf(cookieOf(joined))));
    expect(row.friendKey).toBeNull();
    expect(await doneOf(ownerId)).toEqual(["own-link"]);
  });

  const register = async (cookie: string | null) => {
    const newUser = await run(newOwner());
    await run(ShareRepo.creditInviter(newUser, cookie, new Date()));
    return newUser;
  };

  it("гость зарегистрировался: хозяину — отметка, прошлые визиты — уже его", async () => {
    const guest = await visit();
    const newUser = await register(`other=1; ${guest.cookie}`);
    expect(await doneOf(guest.ownerId)).toEqual(["invited"]);
    users["sid=new"] = player(newUser);
    const later = await visit("sid=new");
    const before = await run(guestRow(guestIdOf(guest.cookie)));
    expect(before.friendKey).toBe(later.friendKey);
  });

  it("гость вошёл в старый аккаунт: прошлые визиты — его, но никто никого не привёл", async () => {
    const guest = await visit();
    const later = await visit(`sid=bob; ${guest.cookie}`);
    const before = await run(guestRow(guestIdOf(guest.cookie)));
    expect(before.friendKey).toBe(later.friendKey);
    expect(await doneOf(guest.ownerId)).toEqual([]);
  });

  it("регистрация без cookie, с поддельной и с cookie уже вошедшего — никто не привёл", async () => {
    const guest = await visit();
    await register(null);
    await register(`${guest.cookie}x`);
    expect(await doneOf(guest.ownerId)).toEqual([]);
    const known = await visit("sid=bob");
    await register(known.cookie);
    expect(await doneOf(known.ownerId)).toEqual([]);
    expect((await run(guestRow(guestIdOf(known.cookie)))).friendKey).toBe(
      known.friendKey,
    );
  });
});

describe("share guest rpc", () => {
  const fakeAuth = Layer.succeed(BetterAuth, {
    handler: async () => new Response(""),
    currentUser: () => Effect.succeed(Option.none()),
  });

  const env = Layer.mergeAll(ShareGuestRpcHandlers, RpcMiddlewares).pipe(
    Layer.provide(fakeAuth),
    Layer.provide(SessionEvents.layer),
    Layer.provideMerge(DbTest),
  );

  const run = <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
  ) => Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));

  const client = RpcTest.makeClient(ShareGuestRpcs);

  it("watchGuest без cookie или с чужим секретом — Unauthorized", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1");
        yield* newGuestRow("g1", "s1", "real-secret");
        const rpc = yield* client;
        const noCookie = yield* rpc["share.watchGuest"](undefined, {
          headers: {},
        }).pipe(Stream.runCollect, Effect.flip);
        const wrongSecret = yield* rpc["share.watchGuest"](undefined, {
          headers: { cookie: guestCookie("g1", "wrong-secret") },
        }).pipe(Stream.runCollect, Effect.flip);
        const unknownGuest = yield* rpc["share.watchGuest"](undefined, {
          headers: { cookie: guestCookie("no-such-guest", "x") },
        }).pipe(Stream.runCollect, Effect.flip);
        return { noCookie, wrongSecret, unknownGuest };
      }),
    );
    expect(result.noCookie._tag).toBe("Unauthorized");
    expect(result.wrongSecret._tag).toBe("Unauthorized");
    expect(result.unknownGuest._tag).toBe("Unauthorized");
  });

  it("watchGuest: streamToken null пока стрим не готов или не защищён; kicked после kick; linkActive false после revoke", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", { shareCode: "CODE00000099" });
        yield* newGuestRow("g1", "s1", "real-secret");
        const db = yield* Db;
        const rpc = yield* client;
        const cookie = guestCookie("g1", "real-secret");
        const watch = () =>
          rpc["share.watchGuest"](undefined, { headers: { cookie } }).pipe(
            Stream.runHead,
          );

        const notReady = yield* watch();

        yield* db
          .update(sessions)
          .set({
            streamUrl: "http://cg-session-s1:8080",
            streamProtected: false,
          })
          .where(eq(sessions.id, "s1"));
        const readyUnprotected = yield* watch();

        yield* db
          .update(sessions)
          .set({ streamProtected: true })
          .where(eq(sessions.id, "s1"));
        const readyProtected = yield* watch();

        const beforeKick = yield* guestRow("g1");
        yield* db
          .update(sessionGuests)
          .set({ kickedAt: new Date() })
          .where(eq(sessionGuests.id, "g1"));
        const afterKick = yield* watch();

        yield* newGuestRow("g2", "s1", "secret-2");
        const beforeRevoke = yield* rpc["share.watchGuest"](undefined, {
          headers: { cookie: guestCookie("g2", "secret-2") },
        }).pipe(Stream.runHead);
        yield* db
          .update(sessions)
          .set({ shareCode: null })
          .where(eq(sessions.id, "s1"));
        const afterRevoke = yield* rpc["share.watchGuest"](undefined, {
          headers: { cookie: guestCookie("g2", "secret-2") },
        }).pipe(Stream.runHead);

        return {
          notReady: Option.getOrThrow(notReady),
          readyUnprotected: Option.getOrThrow(readyUnprotected),
          readyProtected: Option.getOrThrow(readyProtected),
          beforeKickName: beforeKick.name,
          afterKick: Option.getOrThrow(afterKick),
          beforeRevoke: Option.getOrThrow(beforeRevoke),
          afterRevoke: Option.getOrThrow(afterRevoke),
        };
      }),
    );
    expect(result.notReady.streamToken).toBeNull();
    expect(result.readyUnprotected.streamToken).toBeNull();
    expect(result.readyProtected.streamToken).toBe("guest-tok-g1");
    expect(result.afterKick.kicked).toBe(true);
    expect(result.afterKick.streamToken).toBeNull();
    expect(result.beforeRevoke.linkActive).toBe(true);
    expect(result.afterRevoke.linkActive).toBe(false);
  });

  it("guestHeartbeat зрителя: last_seen_at обновлён, last_input_at и client_seen_at — нет", async () => {
    const clientSeen = new Date(Date.now() - 100_000);
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", {
          clientSeenAt: clientSeen,
          lastInputAt: null,
        });
        yield* newGuestRow("g1", "s1", "real-secret", { lastSeenAt: null });
        const rpc = yield* client;
        yield* rpc["share.guestHeartbeat"](
          { inputAgeMs: 1000 },
          { headers: { cookie: guestCookie("g1", "real-secret") } },
        );
        const guest = yield* guestRow("g1");
        const session = yield* sessionRow("s1");
        return { guest, session };
      }),
    );
    expect(result.guest.lastSeenAt).not.toBeNull();
    expect(result.session.lastInputAt).toBeNull();
    expect(result.session.clientSeenAt?.getTime()).toBe(clientSeen.getTime());
  });

  it("guestHeartbeat гостя с местом: last_input_at = greatest(прежний, now − inputAgeMs)", async () => {
    const oldInput = new Date(Date.now() - 3_600_000);
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", { lastInputAt: oldInput });
        yield* newGuestRow("g1", "s1", "real-secret", { slot: 2 });
        const rpc = yield* client;
        const cookie = {
          headers: { cookie: guestCookie("g1", "real-secret") },
        };
        yield* rpc["share.guestHeartbeat"]({ inputAgeMs: 5_000 }, cookie);
        const afterFirst = yield* sessionRow("s1");
        // Второй, более старый отчёт (10 минут) не должен отодвинуть lastInputAt назад.
        yield* rpc["share.guestHeartbeat"]({ inputAgeMs: 600_000 }, cookie);
        const afterSecond = yield* sessionRow("s1");
        return { afterFirst, afterSecond };
      }),
    );
    const firstMs = result.afterFirst.lastInputAt!.getTime();
    expect(Math.abs(firstMs - (Date.now() - 5_000))).toBeLessThan(5_000);
    expect(result.afterSecond.lastInputAt!.getTime()).toBe(firstMs);
  });

  it("guestHeartbeat гостя только с kb_control (без места, без mk) двигает last_input_at", async () => {
    const oldInput = new Date(Date.now() - 3_600_000);
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", { lastInputAt: oldInput });
        yield* newGuestRow("g1", "s1", "real-secret", { kbControl: true });
        const rpc = yield* client;
        yield* rpc["share.guestHeartbeat"](
          { inputAgeMs: 5_000 },
          { headers: { cookie: guestCookie("g1", "real-secret") } },
        );
        const session = yield* sessionRow("s1");
        return { session };
      }),
    );
    expect(
      Math.abs(result.session.lastInputAt!.getTime() - (Date.now() - 5_000)),
    ).toBeLessThan(5_000);
  });

  it("guestHeartbeat выгнанного ничего не меняет", async () => {
    const oldInput = new Date(Date.now() - 3_600_000);
    const result = await run(
      Effect.gen(function* () {
        yield* seed;
        yield* newSession("s1", { lastInputAt: oldInput });
        yield* newGuestRow("g1", "s1", "real-secret", {
          slot: 2,
          kickedAt: new Date(),
          lastSeenAt: null,
        });
        const rpc = yield* client;
        yield* rpc["share.guestHeartbeat"](
          { inputAgeMs: 0 },
          { headers: { cookie: guestCookie("g1", "real-secret") } },
        );
        const guest = yield* guestRow("g1");
        const session = yield* sessionRow("s1");
        return { guest, session };
      }),
    );
    expect(result.guest.lastSeenAt).toBeNull();
    expect(result.session.lastInputAt?.getTime()).toBe(oldInput.getTime());
  });
});
