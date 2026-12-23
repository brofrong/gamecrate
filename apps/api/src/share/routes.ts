// HTTP-вход гостя по ссылке: `GET /api/share/:code` (состояние) и `POST .../join` (cookie
// `cg_guest`). Данные владельца сюда не попадают; `ownerSessionId` — только самому владельцу.
import { Db } from "@cg/db";
import { normalizeShareCode } from "@cg/rpc";
import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { BetterAuth } from "../auth/auth";
import { AppConfig, rpcAllowedOrigins } from "../config";
import { guestSetCookie, parseGuestCookie } from "./guestCookie";
import {
  clientIp,
  makeShareJoinLimiter,
  makeShareMissLimiter,
} from "./missLimiter";
import * as ShareRepo from "./ShareRepo";

const getPath = /^\/api\/share\/([^/?#]+)\/?$/;
const joinPath = /^\/api\/share\/([^/?#]+)\/join\/?$/;

/** Кривой `%`-escape — `undefined`. */
const decodeSegment = (value: string): string | undefined => {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
};

const codeFromUrl = (
  request: HttpServerRequest.HttpServerRequest,
  pattern: RegExp,
): string => {
  const url = new URL(request.url, "http://localhost");
  const match = pattern.exec(url.pathname);
  const raw = match?.[1];
  if (raw === undefined) return "";
  return normalizeShareCode(decodeSegment(raw) ?? "");
};

const json = (body: unknown, status: number) =>
  HttpServerResponse.jsonUnsafe(body, { status });

/** Пустое или кривое тело — как без имени. */
const readJoinName = (request: HttpServerRequest.HttpServerRequest) =>
  HttpServerRequest.toWeb(request).pipe(
    Effect.flatMap((web) =>
      Effect.tryPromise(() => web.json() as Promise<unknown>).pipe(
        Effect.orElseSucceed(() => null),
      ),
    ),
    Effect.orDie,
    Effect.map((body) => {
      if (body === null || typeof body !== "object") return "";
      const name = (body as Record<string, unknown>)["name"];
      return typeof name === "string" ? name : "";
    }),
  );

/**
 * Origin на `POST` — как у `/rpc`, 403 до базы. `Db` берём при построении и даём хендлерам
 * через `provideService`: иначе HttpRouter помечает его `Request.From<"Requires">`, которое
 * снимает только мидлвара роутера, и `HttpApp` перестаёт типизироваться без контекста.
 */
export const ShareRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* BetterAuth;
    const allowedOrigins = rpcAllowedOrigins(yield* AppConfig);
    const db = yield* Db;
    const misses = makeShareMissLimiter();
    const joins = makeShareJoinLimiter();
    const revokedBody = { state: "revoked", game: null, joined: false };

    yield* router.add("GET", "/api/share/:code", (request) =>
      Effect.gen(function* () {
        const ip = clientIp(request.headers);
        if (misses.blocked(ip)) return json(revokedBody, 200);
        const code = codeFromUrl(request, getPath);
        const cookie = parseGuestCookie(request.headers.cookie ?? null);
        const session = yield* auth.currentUser(request.headers);
        const userId = Option.isSome(session) ? session.value.id : null;
        const info = yield* ShareRepo.shareInfo(code, userId, cookie);
        // Отзыв стирает код, так что `revoked` — всегда промах.
        if (info.state === "revoked") misses.miss(ip);
        return json(
          {
            state: info.state,
            game: info.game,
            joined: info.joined,
            ...(info.ownerSessionId !== null
              ? { ownerSessionId: info.ownerSessionId }
              : {}),
          },
          200,
        );
      }).pipe(Effect.provideService(Db, db)),
    );

    yield* router.add("POST", "/api/share/:code/join", (request) =>
      Effect.gen(function* () {
        const origin = request.headers.origin;
        if (origin === undefined || !allowedOrigins.has(origin))
          return HttpServerResponse.text("Forbidden origin", { status: 403 });
        const ip = clientIp(request.headers);
        if (misses.blocked(ip)) return json({ state: "revoked" }, 409);
        const code = codeFromUrl(request, joinPath);
        const cookie = parseGuestCookie(request.headers.cookie ?? null);
        const user = yield* auth.currentUser(request.headers);
        const name = yield* readJoinName(request);
        const result = yield* ShareRepo.join(
          code,
          name,
          cookie,
          !joins.blocked(ip),
          Option.isSome(user) ? user.value.id : null,
        );
        if (result._tag === "revoked") misses.miss(ip);
        if (result._tag === "ok") {
          if (result.created) joins.join(ip);
          return json({ sessionId: result.sessionId }, 200).pipe(
            HttpServerResponse.setHeader(
              "set-cookie",
              guestSetCookie(result.guestId, result.secret),
            ),
          );
        }
        if (result._tag === "kicked") return json({ state: "kicked" }, 403);
        if (result._tag === "busy") return json({ state: "busy" }, 429);
        return json({ state: result._tag }, 409);
      }).pipe(Effect.provideService(Db, db)),
    );
  }),
);
