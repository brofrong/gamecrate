// Части архива «Из ящика» — сырым PUT, а не по RPC: RPC идёт по WebSocket, и 64 МиБ в одном
// сообщении держали бы его целиком в памяти обоих концов. Часть пишется в multipart S3 сразу,
// поэтому повтор части перезаписывает её, а оборванную загрузку можно продолжить.
import { Db } from "@cg/db";
import { Effect, Option, Semaphore, Stream } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { requireAdmin } from "../auth/currentUser";
import { BetterAuth } from "../auth/auth";
import { isUuid } from "../dbErrors";
import { PackageStore } from "./PackageStore";
import { partCount, partSize, UploadPartBytes, uploadTarget } from "./uploads";

const partPath =
  /^\/api\/admin\/own-games\/uploads\/([0-9a-f-]+)\/parts\/(\d{1,6})(?:\?.*)?$/;
const sha256Header = /^[0-9a-f]{64}$/;

const status = (text: string, code: number) =>
  HttpServerResponse.text(text, { status: code });

/**
 * Тело читается в буфер ровно ожидаемого размера: больше не влезет (обрыв на первом лишнем
 * байте), меньше — `undefined`. Хеш считается по ходу, без второго прохода.
 */
const readExactly = (
  request: HttpServerRequest.HttpServerRequest,
  size: number,
) =>
  Effect.gen(function* () {
    const bytes = new Uint8Array(size);
    const hasher = new Bun.CryptoHasher("sha256");
    let received = 0;
    let overflow = false;
    yield* request.stream.pipe(
      Stream.runForEachWhile((chunk) =>
        Effect.sync(() => {
          if (received + chunk.byteLength > size) {
            overflow = true;
            return false;
          }
          bytes.set(chunk, received);
          hasher.update(chunk);
          received += chunk.byteLength;
          return true;
        }),
      ),
      // оборванное клиентом тело — просто неполная часть, её пришлют заново
      Effect.catch(() => Effect.void),
    );
    if (overflow || received !== size) return undefined;
    return { bytes, sha256: hasher.digest("hex") };
  });

/**
 * Каждая часть держит в памяти до 64 МиБ, а у cg-api 512 МБ на всё: две вкладки или два админа
 * без предела уронят api по OOM у всех игроков. Лишнюю часть не ждём, а отвечаем 503 — клиент
 * повторяет 5xx с паузой.
 */
const PARALLEL_PARTS = 2;

/**
 * Порядок: не админ → 403 (тело не читаем); версии нет → 404; загрузка закрыта → 409; номер
 * части вне диапазона, размер или хеш не те → 400; без `Content-Length` → 411; заняты все
 * разрешения → 503 (тело не читаем).
 */
const putPart = (
  request: HttpServerRequest.HttpServerRequest,
  permits: Semaphore.Semaphore,
) =>
  Effect.gen(function* () {
    if ((yield* requireAdmin(request)) === undefined)
      return status("Forbidden", 403);
    const match = partPath.exec(request.url);
    const versionId = match?.[1] ?? "";
    const n = Number(match?.[2]);
    if (!isUuid(versionId)) return status("Not found", 404);
    const target = yield* uploadTarget(versionId);
    if (target === "notFound") return status("Not found", 404);
    if (target === "notUploading") return status("Upload is closed", 409);
    const partBytes = yield* UploadPartBytes;
    if (!(n >= 1 && n <= partCount(target.sizeBytes, partBytes)))
      return status("Bad part number", 400);
    const length = request.headers["content-length"];
    if (length === undefined || !/^\d+$/.test(length))
      return status("Length required", 411);
    const expected = partSize(target.sizeBytes, partBytes, n);
    if (Number(length) !== expected) return status("Bad part size", 400);
    const claimed = request.headers["x-cg-part-sha256"]?.toLowerCase();
    if (claimed === undefined || !sha256Header.test(claimed))
      return status("Bad part hash", 400);
    const store = yield* PackageStore;
    const stored = yield* Semaphore.withPermitsIfAvailable(
      permits,
      1,
      Effect.gen(function* () {
        const body = yield* readExactly(request, expected);
        if (body === undefined) return status("Bad part size", 400);
        if (body.sha256 !== claimed) return status("Bad part hash", 400);
        yield* store.putPart(
          target.objectKey,
          target.s3UploadId,
          n,
          body.bytes,
        );
        return HttpServerResponse.empty({ status: 204 });
      }),
    );
    return Option.getOrElse(stored, () =>
      HttpServerResponse.text("Busy", {
        status: 503,
        headers: { "retry-after": "2" },
      }),
    );
  });

/** Сервисы берём при построении и даём хендлеру через `provideService`, как `OwnGameImagesRoute`. */
export const OwnGameUploadRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* BetterAuth;
    const db = yield* Db;
    const store = yield* PackageStore;
    const partBytes = yield* UploadPartBytes;
    const permits = yield* Semaphore.make(PARALLEL_PARTS);
    yield* router.add(
      "PUT",
      "/api/admin/own-games/uploads/:versionId/parts/:n",
      (request) =>
        putPart(request, permits).pipe(
          Effect.provideService(BetterAuth, auth),
          Effect.provideService(Db, db),
          Effect.provideService(PackageStore, store),
          Effect.provideService(UploadPartBytes, partBytes),
        ),
    );
  }),
);
