// Bun.serve разрешает тело до ≈ 501 МиБ только ради выкладки десктоп-сборок
// `PUT /download/desktop/*` (поток в бакет, свой лимит и свой 413). Остальные маршруты
// читают тело целиком в память (Better Auth — `getBody`, прокси стрима — `readStreamBody`),
// а у `cg-api` `mem_limit: 512m`: один анонимный POST на 500 МБ в `/api/auth/*` положил бы API.
// Поэтому для всего, кроме выкладки и загрузок «Из ящика»: больше 1 МиБ → 413 без чтения тела;
// chunked → 411 (длину заранее не проверить, а честным клиентам она известна всегда); кривой
// `Content-Length` → 400. Загрузки «Из ящика» (части архива до 64 МиБ, картинки до 8 МиБ) сами
// проверяют админа до чтения тела и меряют его своим лимитом. Сообщения RPC идут по WebSocket
// и этим стражем не меряются.
// У `/stream/<id>/*` свой предел `MAX_STREAM_BODY_BYTES` (1 МиБ); у `GET /rpc`, `/healthz`
// и статики тела нет.
import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { maxUploadBytes } from "./download/routes";

export const maxBodyBytes = 1024 * 1024;

/**
 * `maxRequestBodySize` для Bun.serve (main.ts): по умолчанию Bun режет на 128 МБ, а выкладка —
 * до `maxUploadBytes`. Запас в 1 МиБ — чтобы сверх лимита ответил сам маршрут (413), а не обрыв
 * потока в Bun.
 */
export const serverMaxRequestBodySize = maxUploadBytes + 1024 * 1024;

/** Ровно маршруты выкладки: `latest.json` или `<версия>/<файл>`, без лишних сегментов. */
const desktopUploadPath =
  /^\/download\/desktop\/(?:latest\.json|[^/?#]+\/[^/?#]+)(?:\?.*)?$/;

/** `PUT /download/desktop/*` — единственное, чему можно большое и chunked тело. */
export const isDesktopUpload = (method: string, url: string): boolean =>
  method === "PUT" && desktopUploadPath.test(url);

const ownGameUploadPath =
  /^\/api\/admin\/own-games\/(uploads\/[0-9a-f-]+\/parts\/\d+|\d+\/images)(?:\?.*)?$/;

/** Часть архива или картинка «Из ящика»: лимит тела держит сам маршрут. */
export const isOwnGameUpload = (method: string, url: string): boolean =>
  method === "PUT" && ownGameUploadPath.test(url);

/** `undefined` — пропустить. `hasBody`: Bun даёт `body === null`, если тела нет. */
export const bodyVerdict = (
  headers: Readonly<Record<string, string | undefined>>,
  hasBody: boolean,
  limit: number = maxBodyBytes,
): 400 | 411 | 413 | undefined => {
  const length = headers["content-length"];
  if (length !== undefined) {
    if (!/^\d+$/.test(length)) return 400;
    return Number(length) > limit ? 413 : undefined;
  }
  if (headers["transfer-encoding"] !== undefined || hasBody) return 411;
  return undefined;
};

const texts = {
  400: "Bad Content-Length",
  411: "Length required",
  413: "Payload too large",
} as const;

/** Есть ли у запроса тело: у Bun и `toWebHandler` источник — web `Request`. */
const hasBody = (request: HttpServerRequest.HttpServerRequest): boolean =>
  request.source instanceof Request
    ? request.source.body !== null
    : request.headers["transfer-encoding"] !== undefined;

/** `global: true` — срабатывает до поиска маршрута, в том числе на 404. */
export const BodyLimit = HttpRouter.middleware(
  (httpEffect) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
      if (
        isDesktopUpload(request.method, request.url) ||
        isOwnGameUpload(request.method, request.url)
      )
        return httpEffect;
      const verdict = bodyVerdict(request.headers, hasBody(request));
      return verdict === undefined
        ? httpEffect
        : Effect.succeed(
            HttpServerResponse.text(texts[verdict], { status: verdict }),
          );
    }),
  { global: true },
);
