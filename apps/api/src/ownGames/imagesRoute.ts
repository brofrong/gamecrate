// Картинки карточек «Из ящика» в бакете пакетов. Загрузка — сырым PUT, а не по RPC: RPC идёт
// по WebSocket, и мегабайты JPEG в нём держали бы сообщение целиком в памяти обоих концов.
// Хешированное имя неугадываемо, поэтому отдаётся всем. Постоянное имя (cover.jpg) угадать
// легко: у неопубликованной игры его видит только админ, чтобы черновик не утёк по адресу.
import { Db, ownGames } from "@cg/db";
import { OWN_IMAGE_FILE } from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { requireAdmin } from "../auth/currentUser";
import { BetterAuth } from "../auth/auth";
import { imageFileKey, imageKey, PackageStore } from "./PackageStore";

/** Лимит тела загрузки картинки: `BodyLimit` этот маршрут не меряет, держит он сам. */
export const maxImageBytes = 8 * 1024 * 1024;

const uploadPath = /^\/api\/admin\/own-games\/(\d{1,10})\/images(?:\?.*)?$/;
const filePath = /^\/own-games\/(\d{1,10})\/([^/?#]+)(?:\?.*)?$/;

/** Текущая картинка вида: адрес постоянный, поэтому кеш короткий. */
const aliases = {
  "cover.jpg": "cover",
  "header.jpg": "header",
  "hero.jpg": "hero",
} as const;

const status = (text: string, code: number) =>
  HttpServerResponse.text(text, { status: code });

const notFound = () => status("Not found", 404);

const isJpeg = (bytes: Uint8Array): boolean =>
  bytes.length >= 3 &&
  bytes[0] === 0xff &&
  bytes[1] === 0xd8 &&
  bytes[2] === 0xff;

const gameState = (appId: number) =>
  Db.use((db) =>
    db
      .select({
        published: ownGames.published,
        version: ownGames.version,
        deletingAt: ownGames.deletingAt,
        cover: ownGames.cover,
        header: ownGames.header,
        hero: ownGames.hero,
      })
      .from(ownGames)
      .where(eq(ownGames.appId, appId)),
  ).pipe(
    Effect.map(([row]) => row),
    Effect.orDie,
  );

/** Игра видна игрокам: опубликована, есть версия, не удаляется. */
const isShown = (
  game:
    | {
        readonly published: boolean;
        readonly version: string | null;
        readonly deletingAt: Date | null;
        readonly cover: string | null;
        readonly header: string | null;
        readonly hero: string | null;
      }
    | undefined,
) =>
  game !== undefined &&
  game.published &&
  game.version !== null &&
  game.deletingAt === null;

/**
 * Порядок: не админ → 403; игры нет или она удаляется → 404; без `Content-Length` → 411;
 * больше `maxImageBytes` → 413; не JPEG → 400. Origin не проверяем: PUT с другого сайта
 * всегда идёт через CORS-preflight, а CORS api не разрешает.
 */
const upload = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    if ((yield* requireAdmin(request)) === undefined)
      return status("Forbidden", 403);
    const appId = Number(uploadPath.exec(request.url)?.[1]);
    const game = Number.isSafeInteger(appId)
      ? yield* gameState(appId)
      : undefined;
    if (game === undefined || game.deletingAt !== null) return notFound();
    const length = request.headers["content-length"];
    if (length === undefined || !/^\d+$/.test(length))
      return status("Length required", 411);
    if (Number(length) > maxImageBytes) return status("Payload too large", 413);
    const bytes = new Uint8Array(yield* Effect.orDie(request.arrayBuffer));
    if (!isJpeg(bytes)) return status("Not a JPEG", 400);
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    const store = yield* PackageStore;
    const key = imageKey(appId, sha256);
    yield* store.putObject(key, bytes, "image/jpeg");
    return HttpServerResponse.jsonUnsafe({ file: key.split("/").at(-1) });
  });

const serve = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const match = filePath.exec(request.url);
    const appId = Number(match?.[1]);
    const name = match?.[2] ?? "";
    if (!Number.isSafeInteger(appId)) return notFound();
    let file: string | null | undefined;
    let cacheControl: string | null = null;
    if (Object.hasOwn(aliases, name)) {
      const game = yield* gameState(appId);
      file = game?.[aliases[name as keyof typeof aliases]];
      if (file !== null && file !== undefined) {
        if (isShown(game)) {
          cacheControl = "public, max-age=300";
        } else {
          const admin = yield* requireAdmin(request);
          if (admin === undefined) return notFound();
          cacheControl = "private, no-store";
        }
      }
    } else if (OWN_IMAGE_FILE.test(name)) {
      file = name;
      cacheControl = "public, max-age=31536000, immutable";
    } else return notFound();
    if (cacheControl === null || file === null || file === undefined)
      return notFound();
    const store = yield* PackageStore;
    if (!store.configured) return notFound();
    const object = yield* store.getObject(imageFileKey(appId, file));
    if (object === undefined) return notFound();
    const headers = new Headers(object.headers);
    headers.set("content-type", "image/jpeg");
    headers.set("cache-control", cacheControl);
    headers.set("x-content-type-options", "nosniff");
    return HttpServerResponse.fromWeb(
      new Response(object.body, { status: 200, headers }),
    );
  });

/**
 * `Db`, хранилище и `BetterAuth` берём при построении и даём хендлерам через `provideService`,
 * как `ShareRoute`: иначе `HttpApp` перестаёт типизироваться без контекста запроса.
 */
export const OwnGameImagesRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* BetterAuth;
    const db = yield* Db;
    const store = yield* PackageStore;
    const provide = <A, E>(
      effect: Effect.Effect<A, E, BetterAuth | Db | PackageStore>,
    ) =>
      effect.pipe(
        Effect.provideService(BetterAuth, auth),
        Effect.provideService(Db, db),
        Effect.provideService(PackageStore, store),
      );
    yield* router.add("PUT", "/api/admin/own-games/:appId/images", (request) =>
      provide(upload(request)),
    );
    yield* router.add("GET", "/own-games/:appId/:file", (request) =>
      provide(serve(request)),
    );
  }),
);
