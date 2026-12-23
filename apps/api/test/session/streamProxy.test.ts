// Прокси стрима `/stream/<id>/*` на реальном Bun-сервере: HTTP и WebSocket до
// фейкового Selkies (Bun.serve с HTTP- и WS-эхо), проверка владельца и Origin.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Db,
  games,
  sessionGuests,
  sessions,
  sha256Hex,
  user,
  userGames,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type CurrentUserShape,
  GUEST_COOKIE,
  MAX_STREAM_BODY_BYTES,
  RELAY_SECRET_HEADER,
  sessionStreamUrl,
} from "@cg/rpc";
import { BunHttpServer } from "@effect/platform-bun";
import {
  Effect,
  Layer,
  Logger,
  ManagedRuntime,
  Option,
  Redacted,
} from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { BetterAuth } from "../../src/auth/auth";
import { AppConfig } from "../../src/config";
import { HttpApp } from "../../src/http";
import { Mailer } from "../../src/mail/Mailer";
import { PackageStore } from "../../src/ownGames/PackageStore";
import { StreamUpstream } from "../../src/session/streamProxy";
import { ProtonDb } from "../../src/steam/ProtonDb";
import { SteamStoreApi } from "../../src/steam/SteamStoreApi";
import { noAchievements } from "../achievements/noAchievements";
import { noSteamCharts } from "../library/steamCharts";
import { SteamApi } from "../../src/steam/SteamApi";

const player = (id: string): CurrentUserShape => ({
  id,
  name: id,
  image: null,
  role: "player",
  steamId: null,
  email: null,
  emailVerified: false,
});
const users: Record<string, CurrentUserShape> = {
  "sid=carol": player("u-carol"),
  "sid=dave": player("u-dave"),
  "sid=erin": player("u-erin"),
  "sid=alice": player("u-alice"),
  "sid=bob": player("u-bob"),
  "sid=frank": player("u-frank"),
  "sid=gina": player("u-gina"),
  "sid=hank": player("u-hank"),
  "sid=ivan": player("u-ivan"),
  "sid=jack": player("u-jack"),
};

/** Строки лога прокси (сообщение + аннотации-объекты JSON) — для проверки, что токенов в них нет. */
const logLines: Array<string> = [];
const captureLogs = Logger.layer([
  Logger.make<unknown, void>((options) => {
    const parts = Array.isArray(options.message)
      ? options.message
      : [options.message];
    logLines.push(
      parts
        .map((part) => (typeof part === "string" ? part : JSON.stringify(part)))
        .join(" "),
    );
  }),
]);

/** Better Auth-заглушка: пользователь по cookie `sid=<имя>`. */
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

const publicOrigin = "http://localhost:3000";

/** `RELAY_SECRET` тестового конфига: прокси шлёт его relay в `x-cg-relay-secret`. */
const testRelaySecret = "test-relay-secret-test-relay-secret-0001";

/**
 * `upstreamFor` — куда на самом деле подключаться вместо
 * `http://cg-session-<id>:8080` (в тестах нет DNS сети `cg-sessions`).
 */
const appDeps = (
  webDistDir: string,
  upstreamFor: (sessionId: string) => string,
) =>
  Layer.mergeAll(
    fakeAuth,
    Layer.succeed(StreamUpstream, upstreamFor),
    DbTest,
    Layer.mock(SteamApi)({}),
    Layer.mock(ProtonDb)({}),
    Layer.mock(SteamStoreApi)({}),
    noAchievements,
    noSteamCharts,
    PackageStore.none,
    Layer.succeed(Mailer, { send: () => Effect.void }),
    Layer.succeed(AppConfig, {
      port: 0,
      publicUrl: `${publicOrigin}/app`,
      databaseUrl: Redacted.make("postgres://unused"),
      steamApiKey: Redacted.make("unused"),
      authSecret: Redacted.make("unused"),
      pocketIdUrl: "https://sso.example.invalid",
      pocketIdClientId: "unused",
      pocketIdClientSecret: Redacted.make("unused"),
      pocketIdAdminGroup: "cloud_gaming_admins",
      allowedOrigins: ["http://localhost:5173"],
      brandHosts: new Map(),
      oauthHosts: {
        google: new Set(["localhost"]),
        yandex: new Set(["localhost"]),
        pocketId: new Set(["localhost"]),
        telegram: new Set(["localhost"]),
      },
      orchestratorRelayUrl: "http://cg-orchestrator:3002",
      relaySecret: Redacted.make(testRelaySecret),
      webDistDir,
      ownGamesDir: "unused",
      smtpUrl: Redacted.make("log://"),
      mailFrom: "GameCrate <test@example.com>",
      google: Option.none(),
      yandex: Option.none(),
      telegram: Option.none(),
    }),
  );

type Echo = {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
};

/**
 * Что видел фейковый Selkies: число HTTP-запросов, закрытия WebSocket, а
 * также кадры от клиента и закрытия с путём соединения (по нему тесты
 * отличают своё соединение — уникальный `?c=` в адресе).
 */
const seen = {
  requests: 0,
  closes: [] as Array<{ code: number; reason: string }>,
  messages: [] as Array<{ path: string; message: string | Uint8Array }>,
  closedPaths: [] as Array<string>,
};

/**
 * Фейковый Selkies: HTTP-эхо запроса (`/redirect?to=<url>` — 302 на `to`) и
 * WS-эхо (первое сообщение — заголовки апгрейда; `close:<code>` — закрыть
 * соединение со стороны Selkies с этим кодом).
 */
const startUpstream = () =>
  Bun.serve<{ path: string; headers: Record<string, string> }>({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const url = new URL(request.url);
      const headers: Record<string, string> = {};
      request.headers.forEach((value, name) => {
        headers[name] = value;
      });
      if (
        server.upgrade(request, {
          data: { path: url.pathname + url.search, headers },
        })
      )
        return undefined;
      seen.requests++;
      const to = url.searchParams.get("to");
      if (url.pathname === "/redirect" && to !== null)
        return new Response(null, { status: 302, headers: { location: to } });
      const echo: Echo = {
        method: request.method,
        path: url.pathname + url.search,
        headers,
        body: await request.text(),
      };
      return Response.json(echo, { headers: { "set-cookie": "evil=1" } });
    },
    websocket: {
      open(ws) {
        ws.send(JSON.stringify(ws.data));
      },
      message(ws, message) {
        seen.messages.push({ path: ws.data.path, message });
        const close = /^close:(\d+)$/.exec(String(message));
        if (close) ws.close(Number(close[1]), "upstream done");
        else ws.send(message);
      },
      close(ws, code, reason) {
        seen.closes.push({ code, reason });
        seen.closedPaths.push(ws.data.path);
      },
    },
  });

/** Сырой WS-апгрейд по TCP: статусная строка ответа сервера. */
const rawUpgrade = (
  port: number,
  path: string,
  headers: Record<string, string>,
) =>
  new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      const lines = Object.entries({
        host: `127.0.0.1:${port}`,
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        ...headers,
      }).map(([name, value]) => `${name}: ${value}`);
      socket.write([`GET ${path} HTTP/1.1`, ...lines, "", ""].join("\r\n"));
    });
    socket.once("data", (data) => {
      resolve(data.toString().split("\r\n")[0] ?? "");
      socket.destroy();
    });
    socket.once("error", reject);
  });

/** Сырой HTTP GET по TCP (путь уходит как есть, без нормализации клиентом). */
const rawGet = (port: number, path: string, headers: Record<string, string>) =>
  new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      const lines = Object.entries({
        host: `127.0.0.1:${port}`,
        connection: "close",
        ...headers,
      }).map(([name, value]) => `${name}: ${value}`);
      socket.write([`GET ${path} HTTP/1.1`, ...lines, "", ""].join("\r\n"));
    });
    socket.once("data", (data) => {
      resolve(data.toString().split("\r\n")[0] ?? "");
      socket.destroy();
    });
    socket.once("error", reject);
  });

/** WebSocket-клиент Bun с заголовками; собирает сообщения. */
const openWs = (url: string, headers: Record<string, string>) =>
  new Promise<{
    ws: WebSocket;
    next: () => Promise<string | ArrayBuffer>;
  }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers } as unknown as string[]);
    ws.binaryType = "arraybuffer";
    const inbox: Array<string | ArrayBuffer> = [];
    const waiters: Array<(m: string | ArrayBuffer) => void> = [];
    ws.addEventListener("message", (event) => {
      const waiter = waiters.shift();
      if (waiter) waiter(event.data);
      else inbox.push(event.data);
    });
    const next = () =>
      new Promise<string | ArrayBuffer>((res) => {
        const message = inbox.shift();
        if (message !== undefined) res(message);
        else waiters.push(res);
      });
    ws.addEventListener("open", () => resolve({ ws, next }), { once: true });
    ws.addEventListener("error", () => reject(new Error("ws error")), {
      once: true,
    });
  });

describe("stream proxy", () => {
  let webDistDir: string;
  let upstream: ReturnType<typeof startUpstream>;
  let runtime: ManagedRuntime.ManagedRuntime<
    HttpServer.HttpServer | Db,
    unknown
  >;
  let port: number;
  const ids = {
    alice: crypto.randomUUID(),
    bob: crypto.randomUUID(),
    ended: crypto.randomUUID(),
    notReady: crypto.randomUUID(),
    down: crypto.randomUUID(),
    forged: crypto.randomUUID(),
    // Защищённые сессии (`stream_protected`) и их гости.
    prot: crypto.randomUUID(),
    prot2: crypto.randomUUID(),
    revoked: crypto.randomUUID(),
    // Незащищённая сессия, где почему-то есть ссылка и гость.
    unprotShared: crypto.randomUUID(),
  };
  /** Гости: id строки `session_guests`, секрет cookie и его токен Selkies. */
  const guest = (
    sessionId: () => string,
    kicked = false,
    slot: number | null = null,
  ) => {
    const id = crypto.randomUUID();
    return {
      id,
      secret: `secret-${id}`,
      token: `guest-tok-${id}`,
      sessionId,
      kicked,
      slot,
      cookie: `${GUEST_COOKIE}=${id}.secret-${id}`,
    };
  };
  const guests = {
    ok: guest(() => ids.prot),
    // Гость с местом геймпада 2.
    slot2: guest(() => ids.prot, false, 2),
    kicked: guest(() => ids.prot, true),
    other: guest(() => ids.prot2),
    revoked: guest(() => ids.revoked),
    unprot: guest(() => ids.unprotShared),
  };
  const ownerToken = "owner-tok-prot";

  beforeAll(async () => {
    webDistDir = await mkdtemp(join(tmpdir(), "cg-web-"));
    upstream = startUpstream();
    // Порт, на котором никто не слушает: апстрим ещё не поднялся.
    const closed = Bun.serve({ port: 0, fetch: () => new Response("") });
    const closedPort = closed.port;
    await closed.stop(true);
    const upstreamFor = (sessionId: string) =>
      sessionId === ids.down
        ? `http://127.0.0.1:${closedPort}`
        : `http://127.0.0.1:${upstream.port}`;

    runtime = ManagedRuntime.make(
      HttpRouter.serve(HttpApp, {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
        Layer.provideMerge(appDeps(webDistDir, upstreamFor)),
        Layer.provideMerge(captureLogs),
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

    // Одна активная сессия на пользователя: у каждого случая свой пользователь.
    await runtime.runPromise(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(user).values(
          [
            "u-alice",
            "u-bob",
            "u-carol",
            "u-dave",
            "u-erin",
            "u-gina",
            "u-hank",
            "u-ivan",
            "u-jack",
          ].map((id) => ({
            id,
            name: id,
            email: `${id}@example.test`,
          })),
        );
        yield* db.insert(games).values({ appId: 10, name: "Hades" });
        yield* db.insert(userGames).values([
          { userId: "u-alice", appId: 10 },
          { userId: "u-bob", appId: 10 },
        ]);
        const row = (id: string, userId: string) => ({
          id,
          userId,
          appId: 10,
          state: "playing" as const,
          streamUrl: sessionStreamUrl(id),
        });
        yield* db.insert(sessions).values([
          row(ids.alice, "u-alice"),
          row(ids.bob, "u-bob"),
          {
            ...row(ids.ended, "u-alice"),
            state: "ended",
            endedAt: new Date(),
          },
          {
            ...row(ids.notReady, "u-carol"),
            state: "starting",
            streamUrl: null,
          },
          // Апстрим ещё не поднялся (никто не слушает порт, см. upstreamFor).
          row(ids.down, "u-dave"),
          // В БД чужой адрес (не cg-session-<id>:8080) — не проксируется.
          {
            ...row(ids.forged, "u-erin"),
            streamUrl: `http://127.0.0.1:${upstream.port}`,
          },
          {
            ...row(ids.prot, "u-gina"),
            streamProtected: true,
            streamToken: ownerToken,
            shareCode: "ProtShare001",
          },
          {
            ...row(ids.prot2, "u-hank"),
            streamProtected: true,
            streamToken: "owner-tok-prot2",
            shareCode: "ProtShare002",
          },
          // Ссылку отозвали: `share_code` = null.
          {
            ...row(ids.revoked, "u-ivan"),
            streamProtected: true,
            streamToken: "owner-tok-revoked",
            shareCode: null,
          },
          {
            ...row(ids.unprotShared, "u-jack"),
            streamProtected: false,
            streamToken: "owner-tok-unprot",
            shareCode: "UnprotShare1",
          },
        ]);
        yield* db.insert(sessionGuests).values(
          Object.values(guests).map((g) => ({
            id: g.id,
            sessionId: g.sessionId(),
            name: "Гость",
            secretHash: sha256Hex(g.secret),
            streamToken: g.token,
            kickedAt: g.kicked ? new Date() : null,
            slot: g.slot,
          })),
        );
      }),
    );
  });

  afterAll(async () => {
    await runtime.dispose();
    await upstream.stop(true);
    await rm(webDistDir, { recursive: true, force: true });
  });

  const http = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual", ...init });

  it("stream proxy forwards http and websocket for owner", async () => {
    // GET: путь без префикса /stream/<id>, query сохраняется.
    const get = await http(`/stream/${ids.alice}/api/status?x=1`, {
      headers: { cookie: "sid=alice; other=2", origin: publicOrigin },
    });
    expect(get.status).toBe(200);
    expect(get.headers.get("set-cookie")).toBeNull();
    const echo = (await get.json()) as Echo;
    expect(echo.method).toBe("GET");
    expect(echo.path).toBe("/api/status?x=1");
    expect(echo.headers["host"]).toBe(`127.0.0.1:${upstream.port}`);
    expect(echo.headers["cookie"]).toBeUndefined();
    expect(echo.headers["origin"]).toBeUndefined();

    // Корень стрима.
    const root = await http(`/stream/${ids.alice}/`, {
      headers: { cookie: "sid=alice" },
    });
    expect(((await root.json()) as Echo).path).toBe("/");

    // Без завершающего слэша — редирект (клиент Selkies строит URL от своего пути).
    const bare = await http(`/stream/${ids.alice}?a=b`, {
      headers: { cookie: "sid=alice" },
    });
    expect(bare.status).toBe(308);
    expect(bare.headers.get("location")).toBe(`/stream/${ids.alice}/?a=b`);

    // POST с телом и разрешённым Origin.
    const post = await http(`/stream/${ids.alice}/api/mode`, {
      method: "POST",
      headers: {
        cookie: "sid=alice",
        origin: "http://localhost:5173",
        "content-type": "application/json",
      },
      body: JSON.stringify({ mode: "webrtc" }),
    });
    expect(post.status).toBe(200);
    const postEcho = (await post.json()) as Echo;
    expect(postEcho.method).toBe("POST");
    expect(postEcho.body).toBe('{"mode":"webrtc"}');
    expect(postEcho.headers["origin"]).toBeUndefined();

    // WebSocket: апгрейд, эхо текста и бинарных кадров.
    const { ws, next } = await openWs(
      `ws://127.0.0.1:${port}/stream/${ids.alice}/api/webrtc/signaling?s=1`,
      { cookie: "sid=alice", origin: publicOrigin },
    );
    const hello = JSON.parse(String(await next())) as {
      path: string;
      headers: Record<string, string>;
    };
    expect(hello.path).toBe("/api/webrtc/signaling?s=1");
    expect(hello.headers["host"]).toBe(`127.0.0.1:${upstream.port}`);
    expect(hello.headers["origin"]).toBeUndefined();
    expect(hello.headers["cookie"]).toBeUndefined();
    ws.send("ping");
    expect(await next()).toBe("ping");
    ws.send(new Uint8Array([1, 2, 3]));
    expect(Array.from(new Uint8Array((await next()) as ArrayBuffer))).toEqual([
      1, 2, 3,
    ]);
    const closed = new Promise<number>((resolve) =>
      ws.addEventListener("close", (event) => resolve(event.code)),
    );
    ws.close(1000);
    expect(await closed).toBe(1000);
  });

  it("stream proxy sends the relay secret on HTTP and WebSocket", async () => {
    // Свой заголовок браузера с тем же именем не проходит — его заменяет секрет.
    const get = await http(`/stream/${ids.alice}/api/status`, {
      headers: { cookie: "sid=alice", [RELAY_SECRET_HEADER]: "forged" },
    });
    expect(get.status).toBe(200);
    const echo = (await get.json()) as Echo;
    expect(echo.headers[RELAY_SECRET_HEADER]).toBe(testRelaySecret);

    const { ws, next } = await openWs(
      `ws://127.0.0.1:${port}/stream/${ids.alice}/api/webrtc/signaling`,
      { cookie: "sid=alice", origin: publicOrigin },
    );
    const hello = JSON.parse(String(await next())) as {
      headers: Record<string, string>;
    };
    expect(hello.headers[RELAY_SECRET_HEADER]).toBe(testRelaySecret);
    ws.close(1000);
  });

  it("stream proxy rejects foreign session", async () => {
    const status = async (path: string, headers: Record<string, string>) =>
      (await http(path, { headers })).status;
    const alicePath = `/stream/${ids.alice}/api/status`;

    // Чужой пользователь, без cookie, несуществующая сессия.
    expect(await status(alicePath, { cookie: "sid=bob" })).toBe(403);
    expect(await status(alicePath, {})).toBe(403);
    expect(
      await status(`/stream/${crypto.randomUUID()}/`, { cookie: "sid=alice" }),
    ).toBe(403);
    // Завершённая сессия и стрим ещё не готов.
    expect(await status(`/stream/${ids.ended}/`, { cookie: "sid=alice" })).toBe(
      403,
    );
    expect(
      await status(`/stream/${ids.notReady}/`, { cookie: "sid=carol" }),
    ).toBe(403);
    // POST с чужим Origin (CSRF с соседнего поддомена).
    expect(
      (
        await http(`/stream/${ids.alice}/api/mode`, {
          method: "POST",
          headers: { cookie: "sid=alice", origin: "https://evil.brofrong.ru" },
          body: "{}",
        })
      ).status,
    ).toBe(403);

    // WebSocket: чужой Origin, без Origin, чужая сессия, без cookie → 403 без апгрейда.
    const wsPath = `/stream/${ids.alice}/api/webrtc/signaling`;
    expect(
      await rawUpgrade(port, wsPath, {
        cookie: "sid=alice",
        origin: "https://evil.brofrong.ru",
      }),
    ).toContain(" 403 ");
    expect(await rawUpgrade(port, wsPath, { cookie: "sid=alice" })).toContain(
      " 403 ",
    );
    expect(
      await rawUpgrade(port, wsPath, {
        cookie: "sid=bob",
        origin: publicOrigin,
      }),
    ).toContain(" 403 ");
    expect(await rawUpgrade(port, wsPath, { origin: publicOrigin })).toContain(
      " 403 ",
    );
    // Контроль: свой Origin и cookie → 101.
    expect(
      await rawUpgrade(port, wsPath, {
        cookie: "sid=alice",
        origin: publicOrigin,
      }),
    ).toContain(" 101 ");
  });

  it("stream proxy caps the request body at MAX_STREAM_BODY_BYTES", async () => {
    const post = (body: BodyInit) =>
      http(`/stream/${ids.alice}/api/upload`, {
        method: "POST",
        headers: { cookie: "sid=alice", origin: publicOrigin },
        body,
      });
    const before = seen.requests;

    // Content-Length больше предела — 413, relay не спрашиваем.
    const declared = await post(new Uint8Array(MAX_STREAM_BODY_BYTES + 1));
    expect(declared.status).toBe(413);
    expect(seen.requests).toBe(before);

    // Chunked без Content-Length — 411 от общего стража тела (bodyLimit.ts) до прокси;
    // свой предел прокси по факту чтения (`readStreamBody`) остаётся вторым рубежом.
    const chunk = new Uint8Array(256 * 1024);
    let sent = 0;
    const chunked = await post(
      new ReadableStream({
        pull(controller) {
          if (sent > MAX_STREAM_BODY_BYTES) controller.close();
          else {
            sent += chunk.byteLength;
            controller.enqueue(chunk);
          }
        },
      }),
    );
    expect(chunked.status).toBe(411);
    expect(seen.requests).toBe(before);

    // Ровно предел проходит.
    const atLimit = await post(new Uint8Array(MAX_STREAM_BODY_BYTES).fill(97));
    expect(atLimit.status).toBe(200);
    expect(((await atLimit.json()) as Echo).body.length).toBe(
      MAX_STREAM_BODY_BYTES,
    );
    expect(seen.requests).toBe(before + 1);
  });

  it("stream proxy answers 502 while the upstream is down", async () => {
    const get = await http(`/stream/${ids.down}/api/status`, {
      headers: { cookie: "sid=dave" },
    });
    expect(get.status).toBe(502);
    expect(
      await rawUpgrade(port, `/stream/${ids.down}/api/webrtc/signaling`, {
        cookie: "sid=dave",
        origin: publicOrigin,
      }),
    ).toContain(" 502 ");
    // Сервер жив после отказов апстрима.
    const ok = await http(`/stream/${ids.alice}/`, {
      headers: { cookie: "sid=alice" },
    });
    expect(ok.status).toBe(200);
  });
  it("stream proxy rejects path tricks and malformed session ids", async () => {
    const before = seen.requests;
    const status = (path: string, cookie = "sid=alice") =>
      rawGet(port, path, { cookie });
    // Обход в чужую сессию через `..`, `%2F`, `%2e%2e`.
    for (const path of [
      `/stream/${ids.alice}/../${ids.bob}/`,
      `/stream/${ids.alice}/../${ids.bob}/api/status`,
      `/stream/${ids.alice}%2F..%2F${ids.bob}/`,
      `/stream/${ids.alice}%2f%2e%2e%2f${ids.bob}/`,
      `/stream/${ids.alice}/%2e%2e/${ids.bob}/`,
      `/stream/${ids.alice}/%2E%2E/${ids.bob}/`,
    ])
      expect(`${path} ${await status(path)}`).toContain(" 403 ");
    // Не uuid — 403 до запроса к БД (без 500 на `\0`).
    for (const path of [
      "/stream/%00/",
      "/stream/%00",
      "/stream/not-a-session/",
      `/stream/${ids.alice.toUpperCase()}/`,
      `/stream/${ids.alice}%00/`,
    ])
      expect(`${path} ${await status(path)}`).toContain(" 403 ");
    expect(
      await rawUpgrade(port, "/stream/%00/api/webrtc/signaling", {
        cookie: "sid=alice",
        origin: publicOrigin,
      }),
    ).toContain(" 403 ");
    // Ни один из этих запросов не дошёл до Selkies.
    expect(seen.requests).toBe(before);
  });

  it("stream proxy refuses a streamUrl other than cg-session-<id>:8080", async () => {
    const before = seen.requests;
    const get = await http(`/stream/${ids.forged}/api/status`, {
      headers: { cookie: "sid=erin" },
    });
    expect(get.status).toBe(502);
    expect(
      await rawUpgrade(port, `/stream/${ids.forged}/api/webrtc/signaling`, {
        cookie: "sid=erin",
        origin: publicOrigin,
      }),
    ).toContain(" 502 ");
    expect(seen.requests).toBe(before);
  });

  it("websocket close propagates both ways", async () => {
    const url = `ws://127.0.0.1:${port}/stream/${ids.alice}/api/webrtc/signaling`;
    const headers = { cookie: "sid=alice", origin: publicOrigin };
    const closeOf = (ws: WebSocket) =>
      new Promise<{ code: number; reason: string }>((resolve) =>
        ws.addEventListener("close", (event) =>
          resolve({ code: event.code, reason: event.reason }),
        ),
      );

    // Браузер закрывает → Selkies получает тот же код.
    const browser = await openWs(url, headers);
    await browser.next();
    const closesBefore = seen.closes.length;
    browser.ws.close(4001, "bye");
    const deadline = Date.now() + 3000;
    while (seen.closes.length === closesBefore && Date.now() < deadline)
      await Bun.sleep(20);
    expect(seen.closes.slice(closesBefore)).toEqual([
      { code: 4001, reason: "bye" },
    ]);

    // Selkies закрывает → браузер получает его код (и прикладной, и 1011).
    for (const code of [4002, 1011]) {
      const upstreamSide = await openWs(url, headers);
      await upstreamSide.next();
      const closed = closeOf(upstreamSide.ws);
      upstreamSide.ws.send(`close:${code}`);
      expect((await closed).code).toBe(code);
    }
  });

  it("proxied responses deny foreign framing and keep redirects under the prefix", async () => {
    const page = await http(`/stream/${ids.alice}/`, {
      headers: { cookie: "sid=alice" },
    });
    expect(page.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self'",
    );
    expect(page.headers.get("x-frame-options")).toBe("SAMEORIGIN");

    const prefix = `/stream/${ids.alice}`;
    const upstreamOrigin = `http://127.0.0.1:${upstream.port}`;
    const location = async (to: string) => {
      const response = await http(
        `${prefix}/redirect?to=${encodeURIComponent(to)}`,
        { headers: { cookie: "sid=alice" } },
      );
      expect(response.status).toBe(302);
      expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
      return response.headers.get("location");
    };
    // Абсолютный путь и адрес самого Selkies → под префикс сессии.
    expect(await location("/target?a=1")).toBe(`${prefix}/target?a=1`);
    expect(await location(`${upstreamOrigin}/deep/t?x=1#h`)).toBe(
      `${prefix}/deep/t?x=1#h`,
    );
    expect(await location(`${sessionStreamUrl(ids.alice)}/p`)).toBe(
      `${prefix}/p`,
    );
    expect(await location(`//127.0.0.1:${upstream.port}/z`)).toBe(
      `${prefix}/z`,
    );
    // Относительный и внешний — без изменений.
    expect(await location("target")).toBe("target");
    expect(await location("https://example.com/x")).toBe(
      "https://example.com/x",
    );
  });

  // Токен Selkies владельцу и гостю, служебные пути, HELLO.

  /** HTTP-эхо апстрима для запроса. */
  const echoOf = async (path: string, init: RequestInit = {}) => {
    const response = await http(path, init);
    expect(response.status).toBe(200);
    return (await response.json()) as Echo;
  };

  /** WS к прокси: первое сообщение апстрима (заголовки апгрейда) уже прочитано. */
  const openStreamWs = async (
    sessionId: string,
    rest: string,
    cookie: string,
  ) => {
    const tag = crypto.randomUUID();
    const path = `${rest}?c=${tag}`;
    const socket = await openWs(
      `ws://127.0.0.1:${port}/stream/${sessionId}${path}`,
      { cookie, origin: publicOrigin },
    );
    const open = JSON.parse(String(await socket.next())) as {
      path: string;
      headers: Record<string, string>;
    };
    return { ...socket, open, path };
  };

  /** HELLO из эха апстрима: тип пира и объект JSON. */
  const parseHello = (frame: string | ArrayBuffer) => {
    const match = /^HELLO (\S+) (.*)$/s.exec(String(frame));
    expect(match).not.toBeNull();
    return {
      peerType: match![1],
      body: JSON.parse(match![2]!) as Record<string, unknown>,
    };
  };

  const helloFields = {
    client_type: "selkies-core",
    client_slot: 1,
    server_token: null,
    display_id: "primary",
    display_position: "right",
  };

  it("protected owner: Authorization: Bearer <stream_token> on HTTP and WebSocket open", async () => {
    const echo = await echoOf(
      `/stream/${ids.prot}/api/status?token=${ownerToken}`,
      { headers: { cookie: "sid=gina" } },
    );
    expect(echo.headers["authorization"]).toBe(`Bearer ${ownerToken}`);
    // `?token=` уходит апстриму как есть (нужен клиенту Selkies).
    expect(echo.path).toBe(`/api/status?token=${ownerToken}`);
    expect(echo.headers["cookie"]).toBeUndefined();

    const socket = await openStreamWs(
      ids.prot,
      "/api/webrtc/signaling",
      "sid=gina",
    );
    expect(socket.open.headers["authorization"]).toBe(`Bearer ${ownerToken}`);
    expect(socket.open.headers[RELAY_SECRET_HEADER]).toBe(testRelaySecret);
    socket.ws.close(1000);
  });

  it("unprotected session: owner without Authorization, as before", async () => {
    const echo = await echoOf(`/stream/${ids.alice}/api/status`, {
      headers: { cookie: "sid=alice" },
    });
    expect(echo.headers["authorization"]).toBeUndefined();
    const socket = await openStreamWs(
      ids.alice,
      "/api/webrtc/signaling",
      "sid=alice",
    );
    expect(socket.open.headers["authorization"]).toBeUndefined();
    socket.ws.close(1000);
  });

  it("guest of the session by cg_guest: Bearer of its token, browser cookie not forwarded", async () => {
    const echo = await echoOf(`/stream/${ids.prot}/api/status`, {
      headers: { cookie: `other=1; ${guests.ok.cookie}` },
    });
    expect(echo.headers["authorization"]).toBe(`Bearer ${guests.ok.token}`);
    expect(echo.headers["cookie"]).toBeUndefined();

    const socket = await openStreamWs(
      ids.prot,
      "/api/webrtc/signaling",
      guests.ok.cookie,
    );
    expect(socket.open.headers["authorization"]).toBe(
      `Bearer ${guests.ok.token}`,
    );
    expect(socket.open.headers["cookie"]).toBeUndefined();
    socket.ws.close(1000);
  });

  it("guest of another session, kicked, after revoke, wrong secret, unprotected session — 403", async () => {
    const before = seen.requests;
    const status = async (sessionId: string, cookie: string) =>
      (
        await http(`/stream/${sessionId}/api/status`, {
          headers: { cookie },
        })
      ).status;
    expect(await status(ids.prot, guests.other.cookie)).toBe(403);
    expect(await status(ids.prot, guests.kicked.cookie)).toBe(403);
    expect(await status(ids.revoked, guests.revoked.cookie)).toBe(403);
    expect(
      await status(ids.prot, `${GUEST_COOKIE}=${guests.ok.id}.wrong-secret`),
    ).toBe(403);
    expect(await status(ids.unprotShared, guests.unprot.cookie)).toBe(403);
    // И на WebSocket — без апгрейда.
    expect(
      await rawUpgrade(port, `/stream/${ids.prot}/api/webrtc/signaling`, {
        cookie: guests.kicked.cookie,
        origin: publicOrigin,
      }),
    ).toContain(" 403 ");
    expect(seen.requests).toBe(before);
  });

  it("logged-in non-owner with a guest cookie is admitted as the guest", async () => {
    const echo = await echoOf(`/stream/${ids.prot}/api/status`, {
      headers: { cookie: `sid=bob; ${guests.ok.cookie}` },
    });
    expect(echo.headers["authorization"]).toBe(`Bearer ${guests.ok.token}`);
  });

  it("Selkies admin paths — 403 on GET and POST even for the owner", async () => {
    const before = seen.requests;
    for (const [sessionId, cookie] of [
      [ids.prot, "sid=gina"],
      [ids.alice, "sid=alice"],
    ] as const)
      for (const rest of [
        "/api/tokens",
        "/API/Tokens/",
        "/api/%74okens",
        "/api/tokens?x=1",
        "/api//switch",
        "/api/sessions/abc",
        // Сегменты `..` после декодирования (`new URL` их не разрешает).
        "/api/x%2F..%2Ftokens",
        "/api/x%2F%2E%2E%2Fswitch",
      ]) {
        const path = `/stream/${sessionId}${rest}`;
        expect(`GET ${path} ${await rawGet(port, path, { cookie })}`).toContain(
          " 403 ",
        );
        const post = await http(path, {
          method: "POST",
          headers: { cookie, origin: publicOrigin },
          body: "{}",
        });
        expect(`POST ${path} ${post.status}`).toBe(`POST ${path} 403`);
        expect(
          `WS ${path} ${await rawUpgrade(port, path, { cookie, origin: publicOrigin })}`,
        ).toContain(" 403 ");
      }
    expect(seen.requests).toBe(before);
  });

  it("browser Authorization and Selkies-Authorization never reach upstream", async () => {
    const forged = {
      authorization: "Bearer forged",
      "selkies-authorization": "Bearer forged",
    };
    const unprot = await echoOf(`/stream/${ids.alice}/api/status`, {
      headers: { cookie: "sid=alice", ...forged },
    });
    expect(unprot.headers["authorization"]).toBeUndefined();
    expect(unprot.headers["selkies-authorization"]).toBeUndefined();
    const prot = await echoOf(`/stream/${ids.prot}/api/status`, {
      headers: { cookie: "sid=gina", ...forged },
    });
    expect(prot.headers["authorization"]).toBe(`Bearer ${ownerToken}`);
    expect(prot.headers["selkies-authorization"]).toBeUndefined();

    const socket = await openWs(
      `ws://127.0.0.1:${port}/stream/${ids.prot}/api/webrtc/signaling`,
      { cookie: "sid=gina", origin: publicOrigin, ...forged },
    );
    const open = JSON.parse(String(await socket.next())) as {
      headers: Record<string, string>;
    };
    expect(open.headers["authorization"]).toBe(`Bearer ${ownerToken}`);
    expect(open.headers["selkies-authorization"]).toBeUndefined();
    socket.ws.close(1000);
  });

  it("upstream failure logs carry no token= value", async () => {
    logLines.length = 0;
    const get = await http(`/stream/${ids.down}/api/status?token=LEAKME1`, {
      headers: { cookie: "sid=dave" },
    });
    expect(get.status).toBe(502);
    expect(
      await rawUpgrade(
        port,
        `/stream/${ids.down}/api/webrtc/signaling?token=LEAKME2`,
        { cookie: "sid=dave", origin: publicOrigin },
      ),
    ).toContain(" 502 ");
    // Предупреждения правда записаны (проверка не пустая).
    expect(logLines.join("\n")).toContain("Stream upstream");
    expect(logLines.join("\n")).not.toContain("LEAKME");
  });

  it("protected owner: HELLO client_token is rewritten to the owner's token, other fields unchanged", async () => {
    const socket = await openStreamWs(
      ids.prot,
      "/api/webrtc/signaling",
      "sid=gina",
    );
    socket.ws.send(
      `HELLO client ${JSON.stringify({ client_token: "someone-else", ...helloFields })}`,
    );
    const hello = parseHello(await socket.next());
    expect(hello.peerType).toBe("client");
    expect(hello.body).toEqual({ client_token: ownerToken, ...helloFields });
    // Дальше кадры идут без изменений в обе стороны.
    socket.ws.send(`HELLO client {"client_token":"x"}`);
    expect(await socket.next()).toBe(`HELLO client {"client_token":"x"}`);
    socket.ws.send(new Uint8Array([7, 8]));
    expect(
      Array.from(new Uint8Array((await socket.next()) as ArrayBuffer)),
    ).toEqual([7, 8]);
    socket.ws.close(1000);
  });

  it("guest sending the owner's token in HELLO — upstream sees the guest's token", async () => {
    const socket = await openStreamWs(
      ids.prot,
      "/api/webrtc/signaling",
      guests.ok.cookie,
    );
    socket.ws.send(
      `HELLO client ${JSON.stringify({ ...helloFields, client_token: ownerToken })}`,
    );
    const hello = parseHello(await socket.next());
    expect(hello.body).toEqual({
      ...helloFields,
      // Место 1 (владельца) гостю без места не достаётся.
      client_slot: -1,
      client_token: guests.ok.token,
    });
    socket.ws.close(1000);
  });

  /** Какой `client_slot` увидел апстрим в HELLO от `cookie` (тело HELLO — `body`). */
  const forwardedSlot = async (
    cookie: string,
    body: Record<string, unknown>,
  ) => {
    const socket = await openStreamWs(
      ids.prot,
      "/api/webrtc/signaling",
      cookie,
    );
    socket.ws.send(`HELLO client ${JSON.stringify(body)}`);
    const hello = parseHello(await socket.next());
    socket.ws.close(1000);
    return hello.body;
  };

  it("guest HELLO: client_slot only the guest's own DB slot, otherwise -1", async () => {
    const claim = (slot: unknown) => ({ ...helloFields, client_slot: slot });
    // Место владельца (1) — гость без места его не выгонит.
    expect(await forwardedSlot(guests.ok.cookie, claim(1))).toEqual({
      ...helloFields,
      client_slot: -1,
      client_token: guests.ok.token,
    });
    // Гость с местом 2 заявляет чужое место 3 — -1; своё 2 — остаётся.
    expect(
      (await forwardedSlot(guests.slot2.cookie, claim(3)))["client_slot"],
    ).toBe(-1);
    expect(
      (await forwardedSlot(guests.slot2.cookie, claim(1)))["client_slot"],
    ).toBe(-1);
    expect(
      (await forwardedSlot(guests.slot2.cookie, claim(2)))["client_slot"],
    ).toBe(2);
    // Без места и с -1 — -1.
    expect(
      (await forwardedSlot(guests.ok.cookie, claim(-1)))["client_slot"],
    ).toBe(-1);
    // Нет поля, строка, null, bool — -1 (в т. ч. "2" у гостя с местом 2).
    const { client_slot: _omit, ...noSlot } = helloFields;
    expect(
      (await forwardedSlot(guests.slot2.cookie, noSlot))["client_slot"],
    ).toBe(-1);
    for (const bad of ["2", "x", null, true, 2.5])
      expect(
        (await forwardedSlot(guests.slot2.cookie, claim(bad)))["client_slot"],
      ).toBe(-1);
  });

  it("owner HELLO: client_slot is forwarded unchanged", async () => {
    for (const slot of [1, 3, -1])
      expect(
        (
          await forwardedSlot("sid=gina", {
            ...helloFields,
            client_slot: slot,
          })
        )["client_slot"],
      ).toBe(slot);
    const { client_slot: _omit, ...noSlot } = helloFields;
    expect(await forwardedSlot("sid=gina", noSlot)).toEqual({
      ...noSlot,
      client_token: ownerToken,
    });
  });

  it("HELLO without client_token gets one added", async () => {
    const socket = await openStreamWs(
      ids.prot,
      "/api/webrtc/signaling",
      "sid=gina",
    );
    socket.ws.send(`HELLO client ${JSON.stringify(helloFields)}`);
    const hello = parseHello(await socket.next());
    expect(hello.body).toEqual({ ...helloFields, client_token: ownerToken });
    socket.ws.close(1000);
  });

  it("/api/ws gets the same HELLO rewrite", async () => {
    const socket = await openStreamWs(ids.prot, "/api/ws", guests.ok.cookie);
    socket.ws.send(`HELLO client {"client_token":"${ownerToken}"}`);
    const hello = parseHello(await socket.next());
    expect(hello.body).toEqual({
      client_token: guests.ok.token,
      client_slot: -1,
    });
    socket.ws.close(1000);
  });

  it("bad first frame (binary, PING, non-JSON HELLO, non-object JSON) closes the client, upstream gets nothing", async () => {
    for (const frame of [
      new Uint8Array([1, 2, 3]),
      "PING",
      "HELLO client not-json",
      'HELLO client ["client_token"]',
    ]) {
      const socket = await openStreamWs(
        ids.prot,
        "/api/webrtc/signaling",
        "sid=gina",
      );
      const closed = new Promise<number>((resolve) =>
        socket.ws.addEventListener("close", (event) => resolve(event.code)),
      );
      socket.ws.send(frame);
      expect(await closed).toBe(1008);
      const deadline = Date.now() + 3000;
      while (
        !seen.closedPaths.some((path) => path.endsWith(socket.path)) &&
        Date.now() < deadline
      )
        await Bun.sleep(20);
      expect(seen.closedPaths.some((path) => path.endsWith(socket.path))).toBe(
        true,
      );
      expect(seen.messages.filter((m) => m.path.endsWith(socket.path))).toEqual(
        [],
      );
    }
  });

  it("/api/websockets: 403 on a protected session, proxied on an unprotected one", async () => {
    expect(
      await rawUpgrade(port, `/stream/${ids.prot}/api/websockets`, {
        cookie: "sid=gina",
        origin: publicOrigin,
      }),
    ).toContain(" 403 ");
    expect(
      await rawUpgrade(port, `/stream/${ids.alice}/api/websockets`, {
        cookie: "sid=alice",
        origin: publicOrigin,
      }),
    ).toContain(" 101 ");
  });

  it("unprotected owner: HELLO is forwarded unchanged", async () => {
    const socket = await openStreamWs(
      ids.alice,
      "/api/webrtc/signaling",
      "sid=alice",
    );
    const frame = `HELLO client {"client_token":"whatever","client_slot":1}`;
    socket.ws.send(frame);
    expect(await socket.next()).toBe(frame);
    socket.ws.close(1000);
  });

  it("HELLO: control char or special char in peer type gets 1008, nothing upstream", async () => {
    for (const peer of [
      "client\x1c", // Unicode control char U+001C (^\)
      "client\x85", // Unicode NEL U+0085
      "a{", // Special JSON char
      'a"',
      "a:",
    ]) {
      const socket = await openStreamWs(
        ids.prot,
        "/api/webrtc/signaling",
        "sid=gina",
      );
      const closed = new Promise<number>((resolve) =>
        socket.ws.addEventListener("close", (event) => resolve(event.code)),
      );
      socket.ws.send(`HELLO ${peer} {}`);
      expect(await closed).toBe(1008);
      const deadline = Date.now() + 3000;
      const path = socket.path;
      while (
        !seen.closedPaths.some((p) => p.endsWith(path)) &&
        Date.now() < deadline
      )
        await Bun.sleep(20);
      expect(seen.closedPaths.some((p) => p.endsWith(path))).toBe(true);
      expect(seen.messages.filter((m) => m.path.endsWith(path))).toEqual([]);
    }
  });

  it("HELLO: double space or tab separator gets 1008", async () => {
    for (const sep of ["  ", "\t"]) {
      const socket = await openStreamWs(
        ids.prot,
        "/api/webrtc/signaling",
        "sid=gina",
      );
      const closed = new Promise<number>((resolve) =>
        socket.ws.addEventListener("close", (event) => resolve(event.code)),
      );
      socket.ws.send(`HELLO${sep}client{}`);
      expect(await closed).toBe(1008);
      const deadline = Date.now() + 3000;
      const path = socket.path;
      while (
        !seen.closedPaths.some((p) => p.endsWith(path)) &&
        Date.now() < deadline
      )
        await Bun.sleep(20);
      expect(seen.closedPaths.some((p) => p.endsWith(path))).toBe(true);
      expect(seen.messages.filter((m) => m.path.endsWith(path))).toEqual([]);
    }
  });

  it("HELLO: strict format still works (control)", async () => {
    const socket = await openStreamWs(
      ids.prot,
      "/api/webrtc/signaling",
      "sid=gina",
    );
    socket.ws.send(`HELLO client_v1 {"client_token":"x","x":1}`);
    const hello = parseHello(await socket.next());
    expect(hello.peerType).toBe("client_v1");
    expect(hello.body).toEqual({
      client_token: ownerToken,
      x: 1,
    });
    socket.ws.close(1000);
  });
});

describe("stream proxy default upstream", () => {
  // Без подмены `StreamUpstream` слоем (как делает `appDeps` выше):
  // апстрим — relay оркестратора из `AppConfig.orchestratorRelayUrl`.
  it("upstream defaults to the orchestrator relay", async () => {
    const webDistDir = await mkdtemp(join(tmpdir(), "cg-web-"));
    const sessionId = crypto.randomUUID();
    const relayRequests: Array<string> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      relayRequests.push(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      return new Response("", { status: 200 });
    }) as typeof fetch;

    const deps = Layer.mergeAll(
      fakeAuth,
      DbTest,
      Layer.mock(SteamApi)({}),
      Layer.mock(ProtonDb)({}),
      Layer.mock(SteamStoreApi)({}),
      noAchievements,
      noSteamCharts,
      PackageStore.none,
      Layer.succeed(Mailer, { send: () => Effect.void }),
      Layer.succeed(AppConfig, {
        port: 0,
        publicUrl: `${publicOrigin}/app`,
        databaseUrl: Redacted.make("postgres://unused"),
        steamApiKey: Redacted.make("unused"),
        authSecret: Redacted.make("unused"),
        pocketIdUrl: "https://sso.example.invalid",
        pocketIdClientId: "unused",
        pocketIdClientSecret: Redacted.make("unused"),
        pocketIdAdminGroup: "cloud_gaming_admins",
        allowedOrigins: ["http://localhost:5173"],
        brandHosts: new Map(),
        oauthHosts: {
          google: new Set(["localhost"]),
          yandex: new Set(["localhost"]),
          pocketId: new Set(["localhost"]),
          telegram: new Set(["localhost"]),
        },
        orchestratorRelayUrl: "http://relay.test:3002",
        relaySecret: Redacted.make(testRelaySecret),
        webDistDir,
        ownGamesDir: "unused",
        smtpUrl: Redacted.make("log://"),
        mailFrom: "GameCrate <test@example.com>",
        google: Option.none(),
        yandex: Option.none(),
        telegram: Option.none(),
      }),
    );

    const runtime = ManagedRuntime.make(
      HttpRouter.serve(HttpApp, {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
        Layer.provideMerge(deps),
        Layer.provideMerge(
          BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }),
        ),
      ),
    );

    try {
      const address = await runtime.runPromise(
        HttpServer.HttpServer.useSync((server) => server.address),
      );
      if (!("port" in address)) throw new Error("expected a TCP address");

      await runtime.runPromise(
        Effect.gen(function* () {
          const db = yield* Db;
          yield* db.insert(user).values({
            id: "u-frank",
            name: "u-frank",
            email: "u-frank@example.test",
          });
          yield* db.insert(games).values({ appId: 11, name: "Hollow Knight" });
          yield* db.insert(userGames).values({ userId: "u-frank", appId: 11 });
          yield* db.insert(sessions).values({
            id: sessionId,
            userId: "u-frank",
            appId: 11,
            state: "playing",
            streamUrl: sessionStreamUrl(sessionId),
          });
        }),
      );

      // По TCP, а не `fetch`: глобальный `fetch` подменён и обслуживает
      // только внутренний запрос прокси к апстриму (см. выше).
      const status = await rawGet(address.port, `/stream/${sessionId}/`, {
        cookie: "sid=frank",
      });
      expect(status).toContain(" 200 ");
      expect(relayRequests).toEqual([
        `http://relay.test:3002/relay/${sessionId}/`,
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      await runtime.dispose();
      await rm(webDistDir, { recursive: true, force: true });
    }
  });
});
