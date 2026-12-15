// Загрузка архива версии частями: `startUpload` → `PUT …/parts/:n` → `uploadStatus` →
// `completeUpload`/`cancelUpload`, бакет в памяти, части по 1 КиБ.
import { describe, expect, it } from "bun:test";
import { Db, ownGames, ownGameVersions } from "@cg/db";
import { seedOwnGame } from "@cg/db/test";
import { OWN_ARCHIVE_MAX_BYTES } from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect, Stream } from "effect";
import { PackageStore } from "../../src/ownGames/PackageStore";
import { addVersion } from "../../src/ownGames/cli";
import {
  archive,
  auth,
  PART,
  player,
  putPart,
  runUpload,
  sha256,
  slice,
  start,
} from "./uploadFixture";

const versionOf = (versionId: string) =>
  Db.use((db) =>
    db.select().from(ownGameVersions).where(eq(ownGameVersions.id, versionId)),
  ).pipe(
    Effect.map(([row]) => row),
    Effect.orDie,
  );

const currentVersion = (appId: number) =>
  Db.use((db) =>
    db
      .select({ version: ownGames.version })
      .from(ownGames)
      .where(eq(ownGames.appId, appId)),
  ).pipe(
    Effect.map(([row]) => row?.version),
    Effect.orDie,
  );

describe("admin.ownGames.startUpload", () => {
  it("checks the format, the size and the game, then opens an uploading version", async () => {
    const result = await runUpload(({ rpc }) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const call = (fileName: string, sizeBytes: number, id = appId) =>
          rpc["admin.ownGames.startUpload"]({
            appId: id,
            fileName,
            sizeBytes,
            command: "",
          }).pipe(Effect.orDie);
        const badFormat = yield* call("game.tgz", 10);
        const tooLarge = yield* call("game.zip", OWN_ARCHIVE_MAX_BYTES + 1);
        const notFound = yield* call("game.zip", 10, appId + 1);
        const first = yield* start(rpc, appId, 2_500, "Game.TAR.ZST");
        const second = yield* start(rpc, appId, 10);
        return {
          badFormat,
          tooLarge,
          notFound,
          first,
          firstRow: yield* versionOf(first.versionId),
          secondRow: yield* versionOf(second.versionId),
        };
      }),
    );
    expect(result.badFormat).toBe("badFormat");
    expect(result.tooLarge).toBe("tooLarge");
    expect(result.notFound).toBe("notFound");
    expect(result.first.partBytes).toBe(PART);
    // seedOwnGame уже завёл версию seq 1.
    expect(result.firstRow).toMatchObject({
      seq: 2,
      version: "2",
      state: "uploading",
      format: "tar.zst",
      fileName: "Game.TAR.ZST",
      sizeBytes: 2_500,
      command: "bin/game",
      uploadedAt: null,
    });
    expect(result.firstRow?.s3UploadId).toBeString();
    expect(result.firstRow?.objectKey).toEndWith(
      `/${result.first.versionId}.tar.zst`,
    );
    expect(result.secondRow).toMatchObject({ seq: 3, version: "3" });
  });
});

describe("PUT /api/admin/own-games/uploads/:versionId/parts/:n", () => {
  it("stores parts, a repeated part overwrites, completeUpload wants all of them", async () => {
    const bytes = archive(2.5 * PART);
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const { versionId } = yield* start(ctx.rpc, appId, bytes.length);
        const status = () =>
          ctx.rpc["admin.ownGames.uploadStatus"]({ versionId }).pipe(
            Effect.orDie,
          );
        const complete = () =>
          ctx.rpc["admin.ownGames.completeUpload"]({ versionId }).pipe(
            Effect.orDie,
          );
        const one = yield* putPart(ctx, versionId, 1, slice(bytes, 1));
        // Сначала мусор с его же хешем, потом повтор — часть перезаписывается.
        const junk = new Uint8Array(PART).fill(9);
        yield* putPart(ctx, versionId, 2, junk);
        const two = yield* putPart(ctx, versionId, 2, slice(bytes, 2));
        const afterTwo = yield* status();
        const badHash = yield* putPart(
          ctx,
          versionId,
          2,
          junk,
          sha256(slice(bytes, 2)),
        );
        const missing = yield* complete();
        const three = yield* putPart(ctx, versionId, 3, slice(bytes, 3));
        const completed = yield* complete();
        const again = yield* complete();
        const row = yield* versionOf(versionId);
        const late = yield* putPart(ctx, versionId, 3, slice(bytes, 3));
        const statusAfter = yield* status();
        return {
          codes: [one.status, two.status, three.status],
          afterTwo,
          badHash: badHash.status,
          missing,
          completed,
          again,
          row,
          late: late.status,
          statusAfter,
          object: ctx.objects.get(row?.objectKey ?? "")?.bytes,
        };
      }),
    );
    expect(result.codes).toEqual([204, 204, 204]);
    expect(result.afterTwo).toEqual({
      parts: [1, 2],
      partBytes: PART,
      sizeBytes: 2.5 * PART,
      fileName: "game.tar.gz",
    });
    expect(result.badHash).toBe(400);
    expect(result.missing).toBe("missingParts");
    expect(result.completed).toBe("ok");
    expect(result.again).toBe("ok");
    expect(result.row?.uploadedAt).toBeInstanceOf(Date);
    expect(result.row?.s3UploadId).toBeNull();
    expect(result.row?.state).toBe("uploading");
    expect(result.late).toBe(409);
    expect(result.statusAfter).toBe("notFound");
    expect(result.object).toEqual(bytes);
  });

  it("rejects a wrong size, a part out of range and a broken hash header", async () => {
    const bytes = archive(2.5 * PART);
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const { versionId } = yield* start(ctx.rpc, appId, bytes.length);
        const send = (path: string, init: RequestInit) =>
          Effect.promise(() => ctx.fetch(path, { method: "PUT", ...init }));
        const part = (n: number) =>
          `/api/admin/own-games/uploads/${versionId}/parts/${n}`;
        const full = slice(bytes, 1);
        return {
          // Последняя часть — ровно остаток, не полная.
          shortMiddle: (yield* putPart(ctx, versionId, 2, slice(bytes, 3)))
            .status,
          fullLast: (yield* putPart(ctx, versionId, 3, full)).status,
          zero: (yield* putPart(ctx, versionId, 0, full)).status,
          four: (yield* putPart(ctx, versionId, 4, full)).status,
          noHash: (yield* send(part(1), {
            body: full,
            headers: { "content-length": String(PART) },
          })).status,
          shortHash: (yield* putPart(ctx, versionId, 1, full, "abc")).status,
          noLength: (yield* send(part(1), {
            body: new Blob([full]).stream(),
            headers: { "x-cg-part-sha256": sha256(full) },
          })).status,
          unknown: (yield* putPart(ctx, crypto.randomUUID(), 1, full)).status,
          notUuid: (yield* putPart(ctx, "abc-def", 1, full)).status,
          parts: yield* ctx.rpc["admin.ownGames.uploadStatus"]({
            versionId,
          }).pipe(Effect.orDie),
        };
      }),
    );
    expect(result).toMatchObject({
      shortMiddle: 400,
      fullLast: 400,
      zero: 400,
      four: 400,
      noHash: 400,
      shortHash: 400,
      noLength: 411,
      unknown: 404,
      notUuid: 404,
      parts: { parts: [] },
    });
  });

  it("a player gets 403 and the body is not read", async () => {
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const { versionId } = yield* start(ctx.rpc, appId, PART);
        auth.current = player;
        let pulled = false;
        const body = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              pulled = true;
              controller.close();
            },
          },
          { highWaterMark: 0 },
        );
        const response = yield* Effect.promise(() =>
          ctx.fetch(`/api/admin/own-games/uploads/${versionId}/parts/1`, {
            method: "PUT",
            body,
            headers: {
              "content-length": String(PART),
              "x-cg-part-sha256": "0".repeat(64),
            },
          }),
        );
        auth.current = null;
        const anonymous = yield* putPart(
          ctx,
          versionId,
          1,
          new Uint8Array(PART),
        );
        return { status: response.status, pulled, anonymous: anonymous.status };
      }),
    );
    expect(result).toEqual({ status: 403, pulled: false, anonymous: 403 });
  });
});

/** Тело части, которое отдаёт байты только после `open()`; `pulled` — api начал его читать. */
const gatedBody = (bytes: Uint8Array) => {
  let markPulled = () => {};
  const pulled = new Promise<void>((resolve) => {
    markPulled = resolve;
  });
  let open = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        markPulled();
        await gate;
        controller.enqueue(bytes);
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { body, pulled, open };
};

/** Тело, которое отдаёт половину `bytes` и закрывается или рвётся. */
const cutBody = (bytes: Uint8Array, how: "close" | "error") =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, bytes.length / 2));
      if (how === "close") controller.close();
      else controller.error(new Error("клиент оборвал соединение"));
    },
  });

describe("PUT частей: предел параллельности и оборванное тело", () => {
  it("третья часть при двух в полёте получает 503, после них проходит", async () => {
    const bytes = archive(3 * PART);
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const { versionId } = yield* start(ctx.rpc, appId, bytes.length);
        const send = (n: number, body: ReadableStream<Uint8Array>) =>
          ctx.fetch(`/api/admin/own-games/uploads/${versionId}/parts/${n}`, {
            method: "PUT",
            body,
            headers: {
              "content-length": String(PART),
              "x-cg-part-sha256": sha256(slice(bytes, n)),
            },
          });
        const one = gatedBody(slice(bytes, 1));
        const two = gatedBody(slice(bytes, 2));
        const first = send(1, one.body);
        const second = send(2, two.body);
        yield* Effect.promise(() => Promise.all([one.pulled, two.pulled]));
        const busy = yield* putPart(ctx, versionId, 3, slice(bytes, 3));
        one.open();
        two.open();
        const done = yield* Effect.promise(() => Promise.all([first, second]));
        const retry = yield* putPart(ctx, versionId, 3, slice(bytes, 3));
        const parts = yield* ctx.rpc["admin.ownGames.uploadStatus"]({
          versionId,
        }).pipe(Effect.orDie);
        return {
          busy: busy.status,
          retryAfter: busy.headers.get("retry-after"),
          done: done.map((response) => response.status),
          retry: retry.status,
          parts,
        };
      }),
    );
    expect(result).toMatchObject({
      busy: 503,
      retryAfter: "2",
      done: [204, 204],
      retry: 204,
      parts: { parts: [1, 2, 3] },
    });
  });

  it("тело короче Content-Length — 400 без части, повтор той же части проходит", async () => {
    const bytes = archive(PART);
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const { versionId } = yield* start(ctx.rpc, appId, bytes.length);
        const cut = (how: "close" | "error") =>
          Effect.promise(() =>
            ctx.fetch(`/api/admin/own-games/uploads/${versionId}/parts/1`, {
              method: "PUT",
              body: cutBody(bytes, how),
              headers: {
                "content-length": String(PART),
                "x-cg-part-sha256": sha256(bytes),
              },
            }),
          ).pipe(Effect.map((response) => response.status));
        const status = () =>
          ctx.rpc["admin.ownGames.uploadStatus"]({ versionId }).pipe(
            Effect.orDie,
          );
        // Три обрыва подряд при двух разрешениях: каждый обязан вернуть своё.
        const cuts = [
          yield* cut("close"),
          yield* cut("error"),
          yield* cut("close"),
        ];
        const before = yield* status();
        const retry = yield* putPart(ctx, versionId, 1, bytes);
        const after = yield* status();
        return { cuts, before, retry: retry.status, after };
      }),
    );
    expect(result).toMatchObject({
      cuts: [400, 400, 400],
      before: { parts: [] },
      retry: 204,
      after: { parts: [1] },
    });
  });
});

describe("admin.ownGames.cancelUpload", () => {
  it("fails the version, drops the S3 upload; repeats and unknown ids are ok", async () => {
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const { versionId } = yield* start(ctx.rpc, appId, 2 * PART);
        yield* putPart(ctx, versionId, 1, archive(PART));
        const row = yield* versionOf(versionId);
        const cancel = (id: string) =>
          ctx.rpc["admin.ownGames.cancelUpload"]({ versionId: id }).pipe(
            Effect.orDie,
          );
        const first = yield* cancel(versionId);
        const again = yield* cancel(versionId);
        const unknown = yield* cancel(crypto.randomUUID());
        const garbage = yield* cancel("nope");
        const store = yield* PackageStore;
        const listed = yield* Effect.exit(
          store.listParts(row?.objectKey ?? "", row?.s3UploadId ?? ""),
        );
        const late = yield* putPart(ctx, versionId, 2, archive(PART));
        const complete = yield* ctx.rpc["admin.ownGames.completeUpload"]({
          versionId,
        }).pipe(Effect.orDie);
        return {
          answers: [first, again, unknown, garbage],
          after: yield* versionOf(versionId),
          uploadGone: listed._tag === "Failure",
          late: late.status,
          complete,
        };
      }),
    );
    expect(result.answers).toEqual(["ok", "ok", "ok", "ok"]);
    expect(result.after).toMatchObject({
      state: "failed",
      error: "Загрузка отменена",
      s3UploadId: null,
    });
    expect(result.uploadGone).toBe(true);
    expect(result.late).toBe(409);
    expect(result.complete).toBe("notFound");
  });

  it("a cancelled upload that was already assembled loses its object", async () => {
    const bytes = archive(PART);
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const { versionId } = yield* start(ctx.rpc, appId, bytes.length);
        yield* putPart(ctx, versionId, 1, bytes);
        yield* ctx.rpc["admin.ownGames.completeUpload"]({ versionId }).pipe(
          Effect.orDie,
        );
        const key = (yield* versionOf(versionId))?.objectKey ?? "";
        const before = ctx.objects.has(key);
        yield* ctx.rpc["admin.ownGames.cancelUpload"]({ versionId }).pipe(
          Effect.orDie,
        );
        return { before, after: ctx.objects.has(key) };
      }),
    );
    expect(result).toEqual({ before: true, after: false });
  });
});

describe("cli add-version", () => {
  /** Ошибка CLI как значение; успех здесь — провал теста. */
  const refused = <A, E>(effect: Effect.Effect<A, E, Db | PackageStore>) =>
    Effect.flip(effect).pipe(Effect.orDie);

  const chunks = (bytes: Uint8Array, size: number) =>
    Stream.fromIterable(
      Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) =>
        bytes.slice(i * size, (i + 1) * size),
      ),
    );

  it("streams stdin in parts, makes a ready current version and keeps the given name", async () => {
    // Куски stdin не совпадают с границами частей.
    const bytes = archive(2.5 * PART);
    const result = await runUpload(({ objects }) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({
          slug: "soh",
          name: "SoH",
          version: "9.3.0",
        });
        const added = yield* addVersion(
          { slug: "soh", version: "9.3.1-1", command: "", format: "tar.gz" },
          chunks(bytes, 700),
        ).pipe(Effect.orDie);
        const next = yield* addVersion(
          { slug: "soh", command: "bin/soh", format: "zip" },
          chunks(bytes.slice(0, 100), 33),
        ).pipe(Effect.orDie);
        const taken = yield* refused(
          addVersion(
            { slug: "soh", version: "9.3.1-1", command: "", format: "tar.gz" },
            chunks(bytes, 700),
          ),
        );
        const noGame = yield* refused(
          addVersion(
            { slug: "nope", command: "", format: "tar.gz" },
            chunks(bytes, 700),
          ),
        );
        const empty = yield* refused(
          addVersion(
            { slug: "soh", command: "", format: "tar.gz" },
            Stream.empty,
          ),
        );
        const rows = yield* Db.use((db) =>
          db
            .select()
            .from(ownGameVersions)
            .where(eq(ownGameVersions.appId, appId))
            .orderBy(ownGameVersions.seq),
        ).pipe(Effect.orDie);
        return {
          appId,
          added,
          next,
          taken: taken.message,
          noGame: noGame.message,
          empty: empty.message,
          rows,
          current: yield* currentVersion(appId),
          stored: objects.get(rows[1]?.objectKey ?? "")?.bytes,
          objectCount: [...objects.keys()].filter((key) =>
            key.startsWith("packages/"),
          ).length,
        };
      }),
    );
    expect(result.added).toEqual({
      appId: result.appId,
      version: "9.3.1-1",
      sha256: sha256(bytes),
      sizeBytes: bytes.length,
    });
    expect(result.next.version).toBe("3");
    expect(result.taken).toContain("9.3.1-1");
    expect(result.noGame).toContain("nope");
    expect(result.empty).toContain("пуст");
    expect(result.rows.map((row) => [row.seq, row.version, row.state])).toEqual(
      [
        [1, "9.3.0", "ready"],
        [2, "9.3.1-1", "ready"],
        [3, "3", "ready"],
      ],
    );
    expect(result.rows[1]).toMatchObject({
      sha256: sha256(bytes),
      sizeBytes: bytes.length,
      s3UploadId: null,
      format: "tar.gz",
    });
    expect(result.rows[1]?.uploadedAt).toBeInstanceOf(Date);
    expect(result.rows[2]?.command).toBe("bin/soh");
    expect(result.current).toBe("3");
    expect(result.stored).toEqual(bytes);
    // Отказы не оставили объектов: только две загруженные версии.
    expect(result.objectCount).toBe(2);
  });

  it("refuses a cut-off stdin when the expected sha256 is given", async () => {
    // Оборванный ssh даёт EOF, а не ошибку: без ожидаемого хеша обрезок стал бы версией.
    const bytes = archive(2.5 * PART);
    const result = await runUpload(({ objects }) =>
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const cut = yield* refused(
          addVersion(
            {
              slug: "soh",
              command: "",
              format: "tar.gz",
              sha256: sha256(bytes),
            },
            chunks(bytes.slice(0, PART + 10), 700),
          ),
        );
        const badHash = yield* refused(
          addVersion(
            { slug: "soh", command: "", format: "tar.gz", sha256: "abc" },
            chunks(bytes, 700),
          ),
        );
        const whole = yield* addVersion(
          {
            slug: "soh",
            command: "",
            format: "tar.gz",
            sha256: sha256(bytes),
          },
          chunks(bytes, 700),
        ).pipe(Effect.orDie);
        const rows = yield* Db.use((db) =>
          db
            .select({ version: ownGameVersions.version })
            .from(ownGameVersions)
            .where(eq(ownGameVersions.appId, appId)),
        ).pipe(Effect.orDie);
        return {
          cut: cut.message,
          badHash: badHash.message,
          whole,
          rows,
          objectCount: [...objects.keys()].filter((key) =>
            key.startsWith("packages/"),
          ).length,
        };
      }),
    );
    expect(result.cut).toContain("SHA-256");
    expect(result.badHash).toContain("SHA-256");
    expect(result.whole.sha256).toBe(sha256(bytes));
    // Версия seedOwnGame и одна загруженная: отказы строк и объектов не оставили.
    expect(result.rows).toHaveLength(2);
    expect(result.objectCount).toBe(1);
  });

  it("fails with a message when S3 is not configured", async () => {
    const message = await Effect.runPromise(
      Effect.flip(
        addVersion(
          { slug: "soh", command: "", format: "tar.gz" },
          Stream.empty,
        ),
      ).pipe(
        Effect.map((error) => error.message),
        Effect.provide(PackageStore.none),
        Effect.provideService(Db, {} as Db["Service"]),
      ),
    );
    expect(message).toContain("OWN_GAMES_S3_ACCESS_KEY");
  });
});
