// HTTP-вход гостя по ссылке на сессию (спека «Ссылка на сессию» §4, задача 8):
//   GET /api/share/:code        — состояние ссылки (без входа): понять, можно
//                                  ли показать «Войти» и что показать (игра,
//                                  владелец — только самому владельцу).
//   POST /api/share/:code/join  — войти по ссылке, получить cookie гостя
//                                  (`cg_guest`) и `sessionId` для подключения
//                                  к стриму.
// Данные владельца (userId, email, имя) никогда не попадают в эти ответы —
// только `ownerSessionId`, когда запрос пришёл от самого владельца (его
// Better Auth cookie совпадает с `userId` сессии); остальным гостям та же
// ссылка отвечает без этого поля.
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

/** Декодирует сегмент пути; кривой `%`-escape (а не просто неизвестный код) — `undefined`. */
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

/** Тело `POST /join` ({name?: string}); пустое/кривое тело — как без имени. */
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
 * Маршруты `GET /api/share/:code` и `POST /api/share/:code/join` (сторона
 * гостя задачи 8). Origin на `POST` — та же проверка, что `/rpc` в
 * `http.ts` (`rpcAllowedOrigins`), захваченная один раз при построении
 * маршрута, как там; чужой или отсутствующий Origin — 403 до любой работы с
 * базой. `Db` тоже берём один раз здесь и прибиваем к обработчикам через
 * `Effect.provideService` (как `auth`/`allowedOrigins`) — иначе `Db` в типе
 * хендлера всплывает наружу как требование самого маршрута (HttpRouter v2
 * помечает его `Request.From<"Requires", ...>`, которое снимается только
 * мидлварой роутера, а не обычным `Layer.provide`), и собранный `HttpApp`
 * перестаёт типизироваться как не требующий контекста в тестах/`toWebHandler`.
 */
export const ShareRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* BetterAuth;
    const allowedOrigins = rpcAllowedOrigins(yield* AppConfig);
    const db = yield* Db;
    // Подбор короткого кода: адрес с исчерпанным лимитом промахов получает
    // «ссылка не действует» на любой код, без обращения к базе.
    const misses = makeShareMissLimiter();
    // Флуд новых гостей по одной (валидной) ссылке: адрес с исчерпанным
    // лимитом новых входов за окно получает «busy» на новый вход, но
    // повторный вход своих же (живая cookie) всё равно проходит (см.
    // `ShareRepo.join`).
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
        // `revoked` — кода нет в базе (отзыв стирает код) или он кривой: промах.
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
        const name = yield* readJoinName(request);
        const result = yield* ShareRepo.join(
          code,
          name,
          cookie,
          !joins.blocked(ip),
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
