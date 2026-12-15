// Проверка собранных архивов и уборка брошенных загрузок: проходы `verify`/`sweep` вызываются
// напрямую (циклы по 10 с и раз в час — в `PackageVerifier.layer`).
import { describe, expect, it } from "bun:test";
import { Db, ownGames, ownGameVersions } from "@cg/db";
import { seedOwnGame } from "@cg/db/test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { createOwnGame } from "../../src/ownGames/OwnGamesAdmin";
import { PackageStore } from "../../src/ownGames/PackageStore";
import { PackageVerifier } from "../../src/ownGames/PackageVerifier";
import { startUpload } from "../../src/ownGames/uploads";
import {
  archive,
  PART,
  putPart,
  runUpload,
  sha256,
  start,
  uploadWhole,
} from "./uploadFixture";

const verifier = PackageVerifier.make;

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

/** Игра из админки без версий; `legacy` — текущая версия без строки версии, как у SoH. */
const newGame = (legacy?: string) =>
  Effect.gen(function* () {
    const created = yield* createOwnGame({ name: "Куб", slug: "kub" });
    if (typeof created === "string") return yield* Effect.die(created);
    if (legacy !== undefined)
      yield* Db.use((db) =>
        db
          .update(ownGames)
          .set({ version: legacy })
          .where(eq(ownGames.appId, created.appId)),
      ).pipe(Effect.orDie);
    return created.appId;
  });

describe("PackageVerifier.verify", () => {
  it("hashes the assembled object, marks it ready and makes it current", async () => {
    const first = archive(2.5 * PART);
    const second = archive(PART + 3).reverse();
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const pass = (yield* verifier).verify;
        const appId = yield* newGame();
        const v1 = yield* uploadWhole(ctx, appId, first);
        const before = yield* versionOf(v1);
        yield* pass;
        const one = yield* versionOf(v1);
        const currentOne = yield* currentVersion(appId);
        const v2 = yield* uploadWhole(ctx, appId, second);
        yield* pass;
        // Повторный проход ничего не трогает.
        yield* pass;
        return {
          before,
          one,
          currentOne,
          two: yield* versionOf(v2),
          currentTwo: yield* currentVersion(appId),
        };
      }),
    );
    expect(result.before?.state).toBe("uploading");
    expect(result.one).toMatchObject({
      state: "ready",
      version: "1",
      sha256: sha256(first),
      error: null,
    });
    expect(result.currentOne).toBe("1");
    expect(result.two).toMatchObject({
      state: "ready",
      version: "2",
      sha256: sha256(second),
    });
    expect(result.currentTwo).toBe("2");
  });

  it("an older version finishing later does not replace a newer current one", async () => {
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const pass = (yield* verifier).verify;
        const appId = yield* newGame();
        const older = yield* start(ctx.rpc, appId, PART);
        const newer = yield* uploadWhole(ctx, appId, archive(PART));
        yield* pass;
        yield* putPart(ctx, older.versionId, 1, archive(PART));
        yield* ctx.rpc["admin.ownGames.completeUpload"]({
          versionId: older.versionId,
        }).pipe(Effect.orDie);
        yield* pass;
        return {
          older: yield* versionOf(older.versionId),
          newer: yield* versionOf(newer),
          current: yield* currentVersion(appId),
        };
      }),
    );
    expect(result.older).toMatchObject({ version: "1", state: "ready" });
    expect(result.newer).toMatchObject({ version: "2", state: "ready" });
    expect(result.current).toBe("2");
  });

  it("a current version without a version row (legacy SoH) gives way to any ready one", async () => {
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const pass = (yield* verifier).verify;
        const appId = yield* newGame("9.3.1-1");
        yield* uploadWhole(ctx, appId, archive(PART));
        yield* pass;
        return yield* currentVersion(appId);
      }),
    );
    expect(result).toBe("1");
  });

  it("a size mismatch fails the version and drops the object", async () => {
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const pass = (yield* verifier).verify;
        const appId = yield* newGame();
        const versionId = yield* uploadWhole(ctx, appId, archive(PART));
        const row = yield* versionOf(versionId);
        ctx.objects.set(row?.objectKey ?? "", {
          bytes: archive(PART - 1),
          type: "application/octet-stream",
        });
        yield* pass;
        return {
          row: yield* versionOf(versionId),
          object: ctx.objects.has(row?.objectKey ?? ""),
          current: yield* currentVersion(appId),
        };
      }),
    );
    expect(result.row?.state).toBe("failed");
    expect(result.row?.error).toContain("1023");
    expect(result.object).toBe(false);
    expect(result.current).toBeNull();
  });

  it("a cancelled version is not revived by a pass", async () => {
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const pass = (yield* verifier).verify;
        const appId = yield* newGame();
        const versionId = yield* uploadWhole(ctx, appId, archive(PART));
        yield* ctx.rpc["admin.ownGames.cancelUpload"]({ versionId }).pipe(
          Effect.orDie,
        );
        yield* pass;
        return {
          row: yield* versionOf(versionId),
          current: yield* currentVersion(appId),
        };
      }),
    );
    expect(result.row?.state).toBe("failed");
    expect(result.current).toBeNull();
  });
});

const startNow = (appId: number, sizeBytes: number) =>
  startUpload({ appId, fileName: "game.tar.gz", sizeBytes, command: "" }).pipe(
    Effect.flatMap((started) =>
      typeof started === "string"
        ? Effect.die(new Error(started))
        : Effect.succeed(started),
    ),
  );

describe("PackageVerifier.sweep", () => {
  it("aborts uploads older than a day and fails their versions", async () => {
    const result = await runUpload((ctx) =>
      Effect.gen(function* () {
        const sweep = (yield* verifier).sweep;
        const store = yield* PackageStore;
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        return yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.now());
          // Напрямую, а не по RPC: хендлер RPC живёт не на TestClock.
          const old = yield* startNow(appId, 2 * PART);
          yield* putPart(ctx, old.versionId, 1, archive(PART));
          // Загрузка в S3 без строки версии (api упал между createUpload и вставкой).
          yield* store.createUpload(`packages/${appId}/orphan.zip`);
          yield* TestClock.adjust("23 hours");
          const fresh = yield* startNow(appId, PART);
          yield* TestClock.adjust("2 hours");
          yield* sweep;
          return {
            old: yield* versionOf(old.versionId),
            fresh: yield* versionOf(fresh.versionId),
            leftInS3: (yield* store.staleUploads(
              new Date(Date.now() + 365 * 24 * 3600 * 1000),
            )).map((upload) => upload.key),
            freshKey: (yield* versionOf(fresh.versionId))?.objectKey,
          };
        }).pipe(Effect.provide(TestClock.layer()));
      }),
    );
    expect(result.old).toMatchObject({
      state: "failed",
      error: "Загрузка брошена",
      s3UploadId: null,
    });
    expect(result.fresh?.state).toBe("uploading");
    expect(result.fresh?.s3UploadId).toBeString();
    expect(result.leftInS3).toEqual([result.freshKey ?? ""]);
  });
});
