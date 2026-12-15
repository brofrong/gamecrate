// Общая обвязка тестов загрузки архивов: база, бакет в памяти, части по 1 КиБ, админские RPC
// и сырой маршрут частей поверх них.
import { Db } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { AdminRpcs, type CurrentUserShape } from "@cg/rpc";
import { BunHttpServer } from "@effect/platform-bun";
import { Effect, Layer, Option, type Scope } from "effect";
import { HttpRouter } from "effect/http";
import { RpcTest } from "effect/rpc";
import { AdminRpcHandlers } from "../../src/admin/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import {
  type PackageObject,
  PackageStore,
} from "../../src/ownGames/PackageStore";
import { OwnGameUploadRoute } from "../../src/ownGames/uploadRoute";
import { UploadPartBytes } from "../../src/ownGames/uploads";

export const PART = 1024;

export const admin: CurrentUserShape = {
  id: "u-admin",
  name: "Админ",
  image: null,
  role: "admin",
  steamId: null,
  email: "admin@example.com",
  emailVerified: true,
};
export const player: CurrentUserShape = {
  ...admin,
  id: "u-player",
  role: "player",
};

export const auth = { current: admin as CurrentUserShape | null };
const fakeAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.sync(() => Option.fromNullishOr(auth.current)),
});

const client = RpcTest.makeClient(AdminRpcs);
export type AdminClient = Effect.Success<typeof client>;

export type UploadCtx = {
  readonly rpc: AdminClient;
  readonly objects: Map<string, PackageObject>;
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>;
};

const partBytes = Layer.succeed(UploadPartBytes, PART);

export const sha256 = (bytes: Uint8Array): string =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** Байты архива размера `size`: разные в каждой части, чтобы склейка не совпала случайно. */
export const archive = (size: number): Uint8Array<ArrayBuffer> =>
  new Uint8Array(size).map((_, i) => (i * 7 + Math.floor(i / PART)) % 251);

export const runUpload = <A>(
  body: (
    ctx: UploadCtx,
  ) => Effect.Effect<A, never, Db | PackageStore | Scope.Scope>,
): Promise<A> => {
  auth.current = admin;
  const objects = new Map<string, PackageObject>();
  const store = PackageStore.test(objects);
  const handlers = Layer.mergeAll(AdminRpcHandlers, RpcMiddlewares).pipe(
    Layer.provide(fakeAuth),
    Layer.provide(partBytes),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Db;
      const packageStore = yield* PackageStore;
      const rpc = yield* client;
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            OwnGameUploadRoute.pipe(
              Layer.provide(fakeAuth),
              Layer.provide(Layer.succeed(Db, db)),
              Layer.provide(Layer.succeed(PackageStore, packageStore)),
              Layer.provide(partBytes),
              Layer.provide(BunHttpServer.layerHttpServices),
            ),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );
      const fetch = (path: string, init?: RequestInit) =>
        app.handler(new Request(`http://localhost${path}`, init));
      return yield* body({ rpc, objects, fetch });
    }).pipe(
      Effect.scoped,
      Effect.provide(handlers),
      Effect.provide(partBytes),
      Effect.provide(Layer.merge(DbTest, store)),
    ),
  );
};

/** Сырой PUT части с верным (или заданным) хешем. */
export const putPart = (
  ctx: UploadCtx,
  versionId: string,
  n: number,
  bytes: Uint8Array<ArrayBuffer>,
  hash: string = sha256(bytes),
): Effect.Effect<Response> =>
  Effect.promise(() =>
    ctx.fetch(`/api/admin/own-games/uploads/${versionId}/parts/${n}`, {
      method: "PUT",
      body: bytes,
      headers: {
        "content-length": String(bytes.length),
        "x-cg-part-sha256": hash,
      },
    }),
  );

/** Часть `n` (с 1) архива `bytes`. */
export const slice = (bytes: Uint8Array<ArrayBuffer>, n: number) =>
  bytes.slice((n - 1) * PART, n * PART);

/** Админ: `startUpload` по игре или дефект, если ответ не версия. */
export const start = (
  rpc: AdminClient,
  appId: number,
  sizeBytes: number,
  fileName = "game.tar.gz",
) =>
  rpc["admin.ownGames.startUpload"]({
    appId,
    fileName,
    sizeBytes,
    command: "bin/game",
  }).pipe(
    Effect.flatMap((started) =>
      typeof started === "string"
        ? Effect.die(new Error(started))
        : Effect.succeed(started),
    ),
    Effect.orDie,
  );

/** Загрузить весь архив частями и закрыть загрузку. */
export const uploadWhole = (
  ctx: UploadCtx,
  appId: number,
  bytes: Uint8Array<ArrayBuffer>,
) =>
  Effect.gen(function* () {
    const { versionId } = yield* start(ctx.rpc, appId, bytes.length);
    const count = Math.ceil(bytes.length / PART);
    for (let n = 1; n <= count; n++) {
      const response = yield* putPart(ctx, versionId, n, slice(bytes, n));
      if (response.status !== 204)
        return yield* Effect.die(new Error(`part ${n}: ${response.status}`));
    }
    const completed = yield* ctx.rpc["admin.ownGames.completeUpload"]({
      versionId,
    }).pipe(Effect.orDie);
    if (completed !== "ok") return yield* Effect.die(new Error(completed));
    return versionId;
  });
