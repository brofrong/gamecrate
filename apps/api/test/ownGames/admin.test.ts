import { describe, expect, it } from "bun:test";
import {
  Db,
  gameRequirements,
  games,
  ownGameCopies,
  ownGames,
  ownGameVersions,
  SHARED_PLACE,
  workers,
} from "@cg/db";
import { DbTest, seedOwnGame } from "@cg/db/test";
import { AdminRpcs, type CurrentUserShape } from "@cg/rpc";
import { and, eq } from "drizzle-orm";
import { Effect, Layer, Option, type Scope } from "effect";
import { RpcTest } from "effect/rpc";
import { AdminRpcHandlers } from "../../src/admin/rpc";
import { BetterAuth } from "../../src/auth/auth";
import { RpcMiddlewares } from "../../src/auth/currentUser";
import {
  imageKey,
  type PackageObject,
  PackageStore,
} from "../../src/ownGames/PackageStore";

const admin: CurrentUserShape = {
  id: "u-admin",
  name: "Админ",
  image: null,
  role: "admin",
  steamId: null,
  email: "admin@example.com",
  emailVerified: true,
};
const player: CurrentUserShape = { ...admin, id: "u-player", role: "player" };

const auth = { current: admin as CurrentUserShape };
const fakeAuth = Layer.succeed(BetterAuth, {
  handler: async () => new Response(""),
  currentUser: () => Effect.sync(() => Option.some(auth.current)),
});

const objects = new Map<string, PackageObject>();

const env = Layer.mergeAll(AdminRpcHandlers, RpcMiddlewares).pipe(
  Layer.provide(fakeAuth),
  Layer.provideMerge(PackageStore.test(objects)),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof env> | Scope.Scope>,
) => {
  auth.current = admin;
  objects.clear();
  return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(env)));
};

const client = RpcTest.makeClient(AdminRpcs);

const hex = (n: number) => `${String(n).repeat(16).slice(0, 16)}.jpg`;
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

const insertCopy = (
  db: Db["Service"],
  versionId: string,
  place: string,
  state: "placing" | "ready" | "failed" | "removing",
  error: string | null = null,
) =>
  db
    .insert(ownGameCopies)
    .values({ versionId, place, state, error })
    .returning({ id: ownGameCopies.id })
    .pipe(Effect.map(([row]) => row?.id ?? ""));

const versionIdOf = (db: Db["Service"], appId: number, version: string) =>
  db
    .select({ id: ownGameVersions.id })
    .from(ownGameVersions)
    .where(
      and(
        eq(ownGameVersions.appId, appId),
        eq(ownGameVersions.version, version),
      ),
    )
    .pipe(Effect.map(([row]) => row?.id ?? ""));

describe("admin.ownGames", () => {
  it("create gives the first own appId, a hidden game and SoH requirements", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        const rpc = yield* client;
        const created = yield* rpc["admin.ownGames.create"]({
          name: "Сборка куба",
          slug: "sborka-kuba",
        });
        const again = yield* rpc["admin.ownGames.create"]({
          name: "Другая сборка",
          slug: "sborka-kuba",
        });
        const [row] = yield* db.select().from(ownGames);
        const [game] = yield* db.select().from(games);
        const [requirements] = yield* db.select().from(gameRequirements);
        return { created, again, row, game, requirements };
      }),
    );
    expect(result.created).toEqual({ appId: 1900000000 });
    expect(result.again).toBe("slugTaken");
    expect(result.row).toMatchObject({
      appId: 1900000000,
      slug: "sborka-kuba",
      version: null,
      published: false,
    });
    expect(result.game?.name).toBe("Сборка куба");
    expect(result.requirements).toMatchObject({
      minVramBytes: 1024 ** 3,
      minRamBytes: 2 * 1024 ** 3,
      minCpuThreads: 2,
    });
  });

  it("player gets Forbidden", async () => {
    const result = await run(
      Effect.gen(function* () {
        auth.current = player;
        const rpc = yield* client;
        return yield* Effect.flip(
          rpc["admin.ownGames.create"]({ name: "X", slug: "x" }),
        );
      }),
    );
    expect(result._tag).toBe("Forbidden");
  });

  it("saveCard then get returns the card; dropped images leave S3", async () => {
    const result = await run(
      Effect.gen(function* () {
        const rpc = yield* client;
        const { appId } = yield* rpc["admin.ownGames.create"]({
          name: "Куб",
          slug: "kub",
        }).pipe(
          Effect.flatMap((created) =>
            typeof created === "string"
              ? Effect.die(created)
              : Effect.succeed(created),
          ),
        );
        for (const n of [1, 2, 3, 4])
          objects.set(imageKey(appId, hex(n).slice(0, 16)), {
            bytes: jpeg,
            type: "image/jpeg",
          });
        const first = yield* rpc["admin.ownGames.saveCard"]({
          appId,
          name: "Кубик",
          description: "Абзац один.\n\nАбзац два.",
          controls: [{ action: "Прыжок", keyboard: "Пробел", gamepad: "A" }],
          source: null,
          images: {
            cover: hex(1),
            header: hex(2),
            hero: null,
            screenshots: [hex(3), hex(4)],
          },
        });
        // Обложка новая, второй скриншот убран: 1.jpg и 4.jpg больше не нужны.
        objects.set(imageKey(appId, hex(5).slice(0, 16)), {
          bytes: jpeg,
          type: "image/jpeg",
        });
        const second = yield* rpc["admin.ownGames.saveCard"]({
          appId,
          name: "Кубик",
          description: "Абзац один.\n\nАбзац два.",
          controls: [{ action: "Прыжок", keyboard: "Пробел", gamepad: "A" }],
          source: { label: "Исходники", url: "https://example.com/kub" },
          images: {
            cover: hex(5),
            header: hex(2),
            hero: null,
            screenshots: [hex(3)],
          },
        });
        const missing = yield* rpc["admin.ownGames.saveCard"]({
          appId: appId + 50,
          name: "Нет",
          description: "",
          controls: [],
          source: null,
          images: { cover: null, header: null, hero: null, screenshots: [] },
        });
        const detail = yield* rpc["admin.ownGames.get"]({ appId });
        const notFound = yield* rpc["admin.ownGames.get"]({
          appId: appId + 50,
        });
        return {
          first,
          second,
          missing,
          detail,
          notFound,
          keys: [...objects.keys()].sort(),
          appId,
        };
      }),
    );
    expect(result.first).toBe("ok");
    expect(result.second).toBe("ok");
    expect(result.missing).toBe("notFound");
    expect(result.notFound).toBe("notFound");
    expect(result.detail).toMatchObject({
      appId: result.appId,
      slug: "kub",
      name: "Кубик",
      version: null,
      published: false,
      description: "Абзац один.\n\nАбзац два.",
      controls: [{ action: "Прыжок", keyboard: "Пробел", gamepad: "A" }],
      source: { label: "Исходники", url: "https://example.com/kub" },
      images: {
        cover: hex(5),
        header: hex(2),
        hero: null,
        screenshots: [hex(3)],
      },
      requirements: {
        minVramBytes: 1024 ** 3,
        minRamBytes: 2 * 1024 ** 3,
        minCpuThreads: 2,
      },
      versions: [],
      copies: [],
    });
    expect(result.keys).toEqual(
      [hex(2), hex(3), hex(5)].map((file) => `images/${result.appId}/${file}`),
    );
  });

  it("get lists versions and copies with place names", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        yield* db
          .insert(workers)
          .values({ id: "brofrong", publicIp: "10.0.0.1", slots: 1 });
        const versionId = yield* versionIdOf(db, appId, "1");
        yield* insertCopy(db, versionId, "brofrong", "ready");
        yield* insertCopy(db, versionId, SHARED_PLACE, "failed", "Мало места");
        const rpc = yield* client;
        return yield* rpc["admin.ownGames.get"]({ appId });
      }),
    );
    if (result === "notFound") throw new Error("notFound");
    expect(result.version).toBe("1");
    expect(result.versions).toMatchObject([
      { version: "1", state: "ready", uploadedParts: 0, error: null },
    ]);
    expect(
      [...result.copies].sort((a, b) => a.place.localeCompare(b.place)),
    ).toMatchObject([
      { place: "brofrong", placeName: "brofrong", state: "ready", error: null },
      {
        place: "shared",
        placeName: "Общая библиотека",
        state: "failed",
        error: "Мало места",
      },
    ]);
  });

  it("retryCopy moves a failed copy to placing and clears the error", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const versionId = yield* versionIdOf(db, appId, "1");
        const copyId = yield* insertCopy(
          db,
          versionId,
          SHARED_PLACE,
          "failed",
          "Нет файла запуска",
        );
        const rpc = yield* client;
        const retried = yield* rpc["admin.ownGames.retryCopy"]({ copyId });
        const [copy] = yield* db
          .select({ state: ownGameCopies.state, error: ownGameCopies.error })
          .from(ownGameCopies)
          .where(eq(ownGameCopies.id, copyId));
        const unknown = yield* rpc["admin.ownGames.retryCopy"]({
          copyId: crypto.randomUUID(),
        });
        const garbage = yield* rpc["admin.ownGames.retryCopy"]({
          copyId: "not-a-uuid",
        });
        return { retried, copy, unknown, garbage };
      }),
    );
    expect(result.retried).toBe("ok");
    expect(result.copy).toEqual({ state: "placing", error: null });
    expect(result.unknown).toBe("notFound");
    expect(result.garbage).toBe("notFound");
  });

  it("delete hides the game and marks it; it leaves the admin list", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seedOwnGame({
          slug: "soh",
          name: "SoH",
          published: true,
        });
        const rpc = yield* client;
        const deleted = yield* rpc["admin.ownGames.delete"]({ appId });
        const [row] = yield* db
          .select({
            published: ownGames.published,
            deletingAt: ownGames.deletingAt,
          })
          .from(ownGames);
        const reopen = yield* rpc["admin.games.setPublished"]({
          appId,
          published: true,
        });
        const list = yield* rpc["admin.games.list"]();
        const unknown = yield* rpc["admin.ownGames.delete"]({
          appId: appId + 1,
        });
        return { deleted, row, reopen, own: list.own, unknown };
      }),
    );
    expect(result.deleted).toBe("ok");
    expect(result.row?.published).toBe(false);
    expect(result.row?.deletingAt).toBeInstanceOf(Date);
    expect(result.reopen).toBe("notFound");
    expect(result.own).toEqual([]);
    expect(result.unknown).toBe("notFound");
  });

  it("list counts copies of the current version and an upload in progress", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const current = yield* versionIdOf(db, appId, "1");
        yield* insertCopy(db, current, "w1", "ready");
        yield* insertCopy(db, current, "w2", "ready");
        yield* insertCopy(db, current, SHARED_PLACE, "failed", "Мало места");
        // Старая версия не считается.
        const [old] = yield* db
          .insert(ownGameVersions)
          .values({
            appId,
            seq: 0,
            version: "0",
            objectKey: `packages/${appId}/old.tar.gz`,
            format: "tar.gz",
            fileName: "old.tar.gz",
            sizeBytes: 1,
            state: "ready",
          })
          .returning({ id: ownGameVersions.id });
        yield* insertCopy(db, old?.id ?? "", "w3", "ready");
        const rpc = yield* client;
        const before = yield* rpc["admin.games.list"]();
        yield* db.insert(ownGameVersions).values({
          appId,
          seq: 2,
          version: "2",
          objectKey: `packages/${appId}/new.tar.gz`,
          format: "tar.gz",
          fileName: "new.tar.gz",
          sizeBytes: 1,
          state: "uploading",
        });
        const after = yield* rpc["admin.games.list"]();
        return { before: before.own[0], after: after.own[0] };
      }),
    );
    expect(result.before).toMatchObject({
      version: "1",
      copiesReady: 2,
      copiesTotal: 3,
      copiesFailed: 1,
      uploading: false,
    });
    expect(result.after?.uploading).toBe(true);
  });

  it("get still opens when an upload is already gone from S3", async () => {
    const result = await run(
      Effect.gen(function* () {
        const db = yield* Db;
        const store = yield* PackageStore;
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const objectKey = `packages/${appId}/gone.tar.gz`;
        const uploadId = yield* store.createUpload(objectKey);
        yield* store.putPart(objectKey, uploadId, 1, new Uint8Array([1]));
        yield* db.insert(ownGameVersions).values({
          appId,
          seq: 2,
          version: "2",
          objectKey,
          format: "tar.gz",
          fileName: "gone.tar.gz",
          sizeBytes: 1,
          state: "uploading",
          s3UploadId: uploadId,
        });
        yield* store.abort(objectKey, uploadId);
        const rpc = yield* client;
        return yield* rpc["admin.ownGames.get"]({ appId });
      }),
    );
    if (result === "notFound") throw new Error("notFound");
    expect(result.versions.map((v) => [v.version, v.uploadedParts])).toEqual([
      ["1", 0],
      ["2", 0],
    ]);
    expect(result.versions.map((v) => v.uploadedAt === null)).toEqual([
      false,
      true,
    ]);
  });

  it("game without a version lists version null and no copies", async () => {
    const result = await run(
      Effect.gen(function* () {
        const rpc = yield* client;
        yield* rpc["admin.ownGames.create"]({ name: "Пусто", slug: "pusto" });
        return (yield* rpc["admin.games.list"]()).own;
      }),
    );
    expect(result).toMatchObject([
      {
        slug: "pusto",
        version: null,
        copiesReady: 0,
        copiesTotal: 0,
        copiesFailed: 0,
        uploading: false,
      },
    ]);
  });
});
