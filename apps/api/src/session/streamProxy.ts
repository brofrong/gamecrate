// Прокси стрима `/stream/<sessionId>/*` (HTTP и WebSocket) → relay оркестратора, который
// тоннелирует до Selkies на сервере сессии: в сети `cg-sessions` нет сессий других серверов.
//
// Доступ: владелец (cookie Better Auth) или гость сессии (`cg_guest`). WebSocket и небезопасные
// методы — только с Origin из `rpcAllowedOrigins`, как `/rpc` (SameSite=Lax уходит и с соседних
// поддоменов). Любой отказ — 403, а не 404: существование чужих сессий не раскрывается.
//
// Защищённая сессия: прокси ставит свой `Authorization: Bearer <токен опознанного человека>`,
// браузерные `Authorization`/`Selkies-Authorization` не проходят. На WebSocket Selkies заголовок
// не проверяет, роль берёт из `client_token` первого кадра `HELLO`, поэтому прокси переписывает
// этот кадр (`rewriteHello`): гость с токеном владельца в `?token=` не станет контроллером.
// Первый кадр не HELLO — браузеру 1008, Selkies 1000 и самого кадра не видит. Остальные
// WebSocket-пути — 403. Служебные пути Selkies принимают
// главный ключ — 403 всем, включая владельца. `?token=` уходит апстриму, но не в логи.
//
// К апстриму: `Origin` убирается после нашей проверки — Selkies с публичным Origin и чужим `Host`
// отвечает 403. Cookie и `Referer` не уходят, `Set-Cookie` апстрима не отдаётся. Каждый запрос
// несёт `RELAY_SECRET`: relay слушает и в сети обратного прокси.
//
// Подключаемся только к relay, не по адресу из БД: `streamUrl` проверяется лишь как признак
// готовности (против SSRF через подделанный отчёт агента).
import { Db } from "@cg/db";
import {
  closeFor,
  isSelkiesAdminPath,
  isSessionId,
  isSessionStreamUrl,
  maskStreamToken,
  normalizeSelkiesPath,
  pipeFrames,
  RELAY_SECRET_HEADER,
  readStreamBody,
  sessionStreamUrl,
  StreamBodyTooLarge,
} from "@cg/rpc";
import { BunSocket } from "@effect/platform-bun";
import { Context, Effect, Fiber, FiberSet, Redacted } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as Socket from "effect/socket/Socket";
import { BetterAuth } from "../auth/auth";
import { AppConfig, rpcAllowedOrigins } from "../config";
import { parseGuestCookie } from "../share/guestCookie";
import { streamAccessOf } from "../share/ShareRepo";

/**
 * Подмена апстрима для тестов (фейковый Selkies). `defaultValue` — заглушка: `Context.Reference`
 * не может прочитать в нём `AppConfig`, поэтому маршрут без подмены берёт адрес из конфига.
 */
export const StreamUpstream = Context.Reference<(sessionId: string) => string>(
  "@cg/api/StreamUpstream",
  { defaultValue: () => sessionStreamUrl },
);

const streamPath = /^\/stream\/([^/?#]+)(\/[^?#]*)?$/;

/** Ожидание заголовков ответа или открытия WebSocket. */
const upstreamTimeout = "10 seconds";

const droppedRequestHeaders = new Set([
  "host",
  "origin",
  "referer",
  "cookie",
  // Свой `Authorization` ставит прокси (токен опознанного человека);
  // `Selkies-Authorization` — запасной заголовок Selkies для того же токена.
  "authorization",
  "selkies-authorization",
  // Сжатие: fetch Bun сам распаковывает ответ — просим без сжатия.
  "accept-encoding",
  "content-length",
  // Hop-by-hop.
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const droppedResponseHeaders = new Set([
  "set-cookie",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const forbidden = HttpServerResponse.text("Forbidden", { status: 403 });
const badGateway = HttpServerResponse.text("Стрим ещё не готов", {
  status: 502,
});
const streamUnavailable = HttpServerResponse.text("Стрим недоступен", {
  status: 502,
});
const payloadTooLarge = HttpServerResponse.text("Слишком большой запрос", {
  status: 413,
});

const isSafeMethod = (method: string) =>
  method === "GET" || method === "HEAD" || method === "OPTIONS";

const isWebSocketUpgrade = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers["upgrade"]?.toLowerCase() === "websocket";

const upstreamUrl = (base: URL, rest: string, search: string) => {
  const url = new URL(base.href);
  url.pathname = base.pathname.replace(/\/+$/, "") + rest;
  url.search = search;
  url.hash = "";
  return url;
};

/** Пути, где Selkies берёт роль из `client_token` первого HELLO (`webrtc_mode.py:3090–3092`). */
const helloPaths = new Set(["/api/webrtc/signaling", "/api/ws"]);

/**
 * `HELLO <тип пира> <JSON>`, сырой JSON. Строгий формат — чтобы прокси и Selkies расщепляли
 * кадр одинаково (`webrtc_signaling_server.py:747`: `split()` или первый `{`), без `\x1c` и т. п.
 */
const helloFrame = /^HELLO ([A-Za-z0-9_-]+) (\{[\s\S]*)$/;

/**
 * `null` — не текст, не `HELLO` или JSON не объект. `guestSlot` — место гостя из базы (`null` —
 * без места; не передан — владелец). Selkies выгоняет держателя заявленного места ещё до
 * проверки токена, а владелец держит место 1, поэтому гостю `client_slot` остаётся только
 * равным его месту (переподключение `#player<N>`), иначе `-1`.
 */
export const rewriteHello = (
  frame: string | Uint8Array,
  token: string,
  guestSlot?: number | null,
): string | null => {
  if (typeof frame !== "string") return null;
  const match = helloFrame.exec(frame);
  if (match === null) return null;
  let body: unknown;
  try {
    body = JSON.parse(match[2] ?? "");
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return null;
  const peerType = match[1];
  const fields: Record<string, unknown> = { ...body, client_token: token };
  if (guestSlot !== undefined) {
    const claimed = fields["client_slot"];
    fields["client_slot"] =
      guestSlot !== null && claimed === guestSlot ? guestSlot : -1;
  }
  return `HELLO ${peerType} ${JSON.stringify(fields)}`;
};

/** Адрес запроса с `token=` бывает в тексте ошибки. */
const logCause = (cause: unknown) => maskStreamToken(String(cause));

const forwardRequestHeaders = (
  request: HttpServerRequest.HttpServerRequest,
  relaySecret: Redacted.Redacted<string>,
  bearer: string | null,
) => {
  const headers = new globalThis.Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (!droppedRequestHeaders.has(name.toLowerCase()))
      headers.set(name, value);
  }
  // После копирования: заголовок браузера с тем же именем заменяется.
  headers.set(RELAY_SECRET_HEADER, Redacted.value(relaySecret));
  if (bearer !== null) headers.set("authorization", `Bearer ${bearer}`);
  return headers;
};

interface Upstream {
  readonly prefix: string;
  readonly origins: ReadonlySet<string>;
  readonly target: URL;
}

const hasScheme = /^[a-z][a-z0-9+.-]*:/i;

/** Абсолютный путь и адрес самого Selkies — под префикс сессии; относительный и внешний — как есть. */
export const rewriteLocation = (location: string, upstream: Upstream) => {
  if (location.startsWith("/") && !location.startsWith("//"))
    return upstream.prefix + location;
  if (!hasScheme.test(location) && !location.startsWith("//")) return location;
  let url: URL;
  try {
    url = new URL(location, upstream.target);
  } catch {
    return location;
  }
  return upstream.origins.has(url.origin)
    ? upstream.prefix + url.pathname + url.search + url.hash
    : location;
};

const forwardResponse = (response: Response, upstream: Upstream) => {
  const headers = new globalThis.Headers();
  response.headers.forEach((value, name) => {
    if (!droppedResponseHeaders.has(name.toLowerCase()))
      headers.set(name, value);
  });
  // Встраивать стрим можно только нашим страницам. Отдельный заголовок CSP:
  // несколько политик действуют одновременно, политика Selkies не ослабляется.
  headers.append("content-security-policy", "frame-ancestors 'self'");
  headers.set("x-frame-options", "SAMEORIGIN");
  const location = headers.get("location");
  if (location !== null)
    headers.set("location", rewriteLocation(location, upstream));
  // fetch уже распаковал тело: исходные кодировка и длина к нему не относятся.
  if (headers.has("content-encoding")) {
    headers.delete("content-encoding");
    headers.delete("content-length");
  }
  return HttpServerResponse.fromWeb(
    new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
  );
};

/** Тело буферизуется для fetch целиком, поэтому больше `MAX_STREAM_BODY_BYTES` — 413 без relay. */
const proxyHttp = (
  request: HttpServerRequest.HttpServerRequest,
  target: URL,
  upstream: Upstream,
  sessionId: string,
  relaySecret: Redacted.Redacted<string>,
  bearer: string | null,
) =>
  Effect.gen(function* () {
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const body = hasBody ? yield* readStreamBody(request) : undefined;
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(target, {
          method: request.method,
          headers: forwardRequestHeaders(request, relaySecret, bearer),
          ...(body === undefined ? {} : { body }),
          redirect: "manual",
          signal,
        }),
      catch: (cause) => cause,
    }).pipe(Effect.timeout(upstreamTimeout));
    return forwardResponse(response, upstream);
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof StreamBodyTooLarge
        ? Effect.succeed(payloadTooLarge)
        : Effect.as(
            Effect.logWarning("Stream upstream HTTP request failed", {
              sessionId,
              cause: logCause(cause),
            }),
            badGateway,
          ),
    ),
  );

/**
 * Сначала соединение с Selkies (не открылось — 502 без апгрейда браузера), потом апгрейд.
 * Идёт в файбере слоя (`runBridge`), а не запроса: когда браузер закрывает WebSocket, Bun
 * прерывает файбер запроса, и мост не успел бы передать Selkies код и причину закрытия.
 */
const proxyWebSocket = (
  request: HttpServerRequest.HttpServerRequest,
  target: URL,
  sessionId: string,
  relaySecret: Redacted.Redacted<string>,
  bearer: string | null,
  guestSlot: number | null | undefined,
) =>
  Effect.gen(function* () {
    const wsTarget = new URL(target.href);
    wsTarget.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    const upstream = yield* Socket.makeWebSocket(wsTarget.href, {
      openTimeout: upstreamTimeout,
      headers: {
        [RELAY_SECRET_HEADER]: Redacted.value(relaySecret),
        ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
      },
    });
    const opened = yield* Effect.result(upstream.reader);
    if (opened._tag === "Failure") {
      yield* Effect.logWarning("Stream upstream WebSocket failed to open", {
        sessionId,
        cause: logCause(opened.failure),
      });
      return badGateway;
    }
    const upstreamWriter = yield* upstream.writer;

    const client = yield* request.upgrade;
    const clientReader = yield* client.reader;
    const clientWriter = yield* client.writer;
    const clientToUpstream =
      bearer === null
        ? pipeFrames(clientReader, upstreamWriter, true)
        : Effect.gen(function* () {
            const first = yield* Effect.result(clientReader.pull);
            if (first._tag === "Failure") {
              yield* upstreamWriter.write(closeFor(first.failure, true));
              return;
            }
            const [frame, ...rest] = first.success;
            const hello = rewriteHello(frame, bearer, guestSlot);
            if (hello === null) {
              // Ни кадра, ни токена в причине: только код и короткий текст.
              yield* clientWriter.write(
                new Socket.CloseEvent(1008, "Expected HELLO"),
              );
              yield* upstreamWriter.write(new Socket.CloseEvent(1000));
              return;
            }
            yield* upstreamWriter.writeAll([hello, ...rest]);
            yield* pipeFrames(clientReader, upstreamWriter, true);
          }).pipe(Effect.ignore);
    yield* Effect.raceFirst(
      pipeFrames(opened.success, clientWriter, false),
      clientToUpstream,
    );
    return HttpServerResponse.empty();
  }).pipe(
    // Конструктор Bun: глобальный (стандартный) не умеет заголовки апгрейда.
    Effect.provide(BunSocket.layerWebSocketConstructor),
    Effect.scoped,
    Effect.catch((cause) =>
      Effect.as(
        Effect.logWarning("Stream WebSocket proxy failed", {
          sessionId,
          cause: logCause(cause),
        }),
        HttpServerResponse.empty(),
      ),
    ),
  );

const handle = (
  request: HttpServerRequest.HttpServerRequest,
  auth: BetterAuth["Service"],
  allowedOrigins: ReadonlySet<string>,
  upstreamFor: (sessionId: string) => string,
  relaySecret: Redacted.Redacted<string>,
  runBridge: (
    bridge: Effect.Effect<HttpServerResponse.HttpServerResponse>,
  ) => Fiber.Fiber<HttpServerResponse.HttpServerResponse>,
) =>
  Effect.gen(function* () {
    // `new URL` нормализует `..` и `%2e%2e` до разбора пути.
    const url = new URL(request.url, "http://localhost");
    const match = streamPath.exec(url.pathname);
    const sessionId = match?.[1];
    // Только uuid: `%00`, `%2F` и прочее — сразу 403, без БД.
    if (match === null || sessionId === undefined || !isSessionId(sessionId))
      return forbidden;
    const rest = match[2];
    // Клиент Selkies строит URL от своего пути, поэтому нужен завершающий слэш.
    if (rest === undefined)
      return HttpServerResponse.redirect(`/stream/${sessionId}/${url.search}`, {
        status: 308,
      });
    // Служебные пути Selkies (главный ключ) — никому, ещё до авторизации. `rest` без query.
    if (isSelkiesAdminPath(rest)) return forbidden;

    const origin = request.headers["origin"];
    const originAllowed = origin !== undefined && allowedOrigins.has(origin);
    const upgrade = isWebSocketUpgrade(request);
    if ((upgrade || !isSafeMethod(request.method)) && !originAllowed)
      return forbidden;

    const user = yield* auth.currentUser(request.headers);
    // `cg_guest` — из исходного заголовка: апстриму cookie не уходят.
    const guestCookie = parseGuestCookie(request.headers["cookie"] ?? null);
    const access = yield* streamAccessOf(
      user._tag === "Some" ? user.value.id : null,
      guestCookie,
      sessionId,
    );
    if (access === null) return forbidden;
    const { streamUrl, bearer } = access;
    const guestSlot = access.guest === null ? undefined : access.guest.slot;
    if (!isSessionStreamUrl(sessionId, streamUrl)) {
      yield* Effect.logWarning("Session streamUrl is not its Selkies address", {
        sessionId,
        streamUrl: maskStreamToken(streamUrl),
      });
      return streamUnavailable;
    }
    // В защищённой сессии WebSocket — только пути с HELLO, где роль задаёт наш токен.
    if (
      upgrade &&
      bearer !== null &&
      !helloPaths.has(normalizeSelkiesPath(rest) ?? "")
    )
      return forbidden;

    const base = new URL(upstreamFor(sessionId));
    const upstream: Upstream = {
      prefix: `/stream/${sessionId}`,
      origins: new Set([base.origin, new URL(streamUrl).origin]),
      target: base,
    };
    const target = upstreamUrl(base, rest, url.search);
    return upgrade
      ? // Прерывание ожидания (файбер запроса) мост не останавливает.
        yield* Fiber.join(
          runBridge(
            proxyWebSocket(
              request,
              target,
              sessionId,
              relaySecret,
              bearer,
              guestSlot,
            ),
          ),
        )
      : yield* proxyHttp(
          request,
          target,
          upstream,
          sessionId,
          relaySecret,
          bearer,
        );
  });

export const StreamProxyRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* BetterAuth;
    const db = yield* Db;
    const config = yield* AppConfig;
    const allowedOrigins = rpcAllowedOrigins(config);
    // `getOrUndefined` не разрешает `defaultValue`: без подмены тестов — relay из конфига.
    const override = Context.getOrUndefined(
      yield* Effect.context<never>(),
      StreamUpstream,
    );
    const upstreamFor =
      override ??
      ((sessionId: string) =>
        `${config.orchestratorRelayUrl}/relay/${sessionId}`);
    // Мосты WebSocket живут в scope слоя: при остановке сервера прерываются.
    const runBridge = yield* FiberSet.makeRuntime<
      never,
      HttpServerResponse.HttpServerResponse,
      never
    >();
    yield* router.add("*", "/stream/:sessionId/*", (request) =>
      handle(
        request,
        auth,
        allowedOrigins,
        upstreamFor,
        config.relaySecret,
        runBridge,
      ).pipe(Effect.provideService(Db, db)),
    );
  }),
);
