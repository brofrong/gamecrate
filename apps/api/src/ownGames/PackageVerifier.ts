// Фон загрузок «Из ящика»: собранный архив хешируется и становится готовой версией, брошенные
// загрузки убираются. Всё состояние — в базе и в S3, поэтому после рестарта api проходы просто
// продолжают с того, что там лежит.
import { Db, ownGameVersions } from "@cg/db";
import { and, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { Cause, Clock, Context, Effect, Layer, Schedule } from "effect";
import { PackageStore } from "./PackageStore";
import { markReady } from "./uploads";

/** Загрузка без закрытия дольше суток считается брошенной. */
const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

export interface PackageVerifierShape {
  /** Один проход проверки собранных архивов. */
  readonly verify: Effect.Effect<void>;
  /** Один проход уборки загрузок старше суток. */
  readonly sweep: Effect.Effect<void>;
}

const logFailure =
  (message: string, annotations: Record<string, unknown> = {}) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<void, never, R> =>
    effect.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError(message, Cause.pretty(cause)),
      ),
      Effect.annotateLogs(annotations),
    );

const failVersion = (
  versionId: string,
  error: string,
  s3UploadId: string | null,
) =>
  Db.use((db) =>
    db
      .update(ownGameVersions)
      .set({ state: "failed", error, s3UploadId: null })
      .where(
        and(
          eq(ownGameVersions.id, versionId),
          eq(ownGameVersions.state, "uploading"),
          s3UploadId === null
            ? isNull(ownGameVersions.s3UploadId)
            : eq(ownGameVersions.s3UploadId, s3UploadId),
        ),
      )
      .returning({ id: ownGameVersions.id }),
  ).pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orDie,
  );

const verifyOne = (row: {
  readonly id: string;
  readonly objectKey: string;
  readonly sizeBytes: number;
}) =>
  Effect.gen(function* () {
    const store = yield* PackageStore;
    const { sha256, sizeBytes } = yield* store.hash(row.objectKey);
    if (sizeBytes !== row.sizeBytes) {
      const failed = yield* failVersion(
        row.id,
        `Размер архива в хранилище ${sizeBytes} Б, ожидалось ${row.sizeBytes} Б`,
        null,
      );
      if (failed) yield* store.deleteObject(row.objectKey);
      return;
    }
    yield* markReady(row.id, sha256);
  }).pipe(
    logFailure("Own game package verification failed", { versionId: row.id }),
  );

const verify = Effect.gen(function* () {
  const rows = yield* Db.use((db) =>
    db
      .select({
        id: ownGameVersions.id,
        objectKey: ownGameVersions.objectKey,
        sizeBytes: ownGameVersions.sizeBytes,
      })
      .from(ownGameVersions)
      .where(
        and(
          eq(ownGameVersions.state, "uploading"),
          isNotNull(ownGameVersions.uploadedAt),
        ),
      ),
  ).pipe(Effect.orDie);
  for (const row of rows) yield* verifyOne(row);
});

/**
 * Сначала S3: там есть и загрузки без строки версии (api упал между `createUpload` и вставкой).
 * Потом база: незакрытые версии, чья загрузка в S3 устарела или сама строка старше суток (S3 уже
 * без загрузки — например, упали между `complete` и отметкой `uploadedAt`).
 */
const sweep = Effect.gen(function* () {
  const store = yield* PackageStore;
  const cutoff = new Date(
    (yield* Clock.currentTimeMillis) - ABANDONED_AFTER_MS,
  );
  const stale = yield* store.staleUploads(cutoff);
  for (const upload of stale)
    yield* store
      .abort(upload.key, upload.uploadId)
      .pipe(
        logFailure("Stale own game upload abort failed", { key: upload.key }),
      );
  const staleIds = stale.map((upload) => upload.uploadId);
  const rows = yield* Db.use((db) =>
    db
      .select({
        id: ownGameVersions.id,
        objectKey: ownGameVersions.objectKey,
        s3UploadId: ownGameVersions.s3UploadId,
      })
      .from(ownGameVersions)
      .where(
        and(
          eq(ownGameVersions.state, "uploading"),
          isNull(ownGameVersions.uploadedAt),
          or(
            lt(ownGameVersions.createdAt, cutoff),
            staleIds.length > 0
              ? inArray(ownGameVersions.s3UploadId, staleIds)
              : undefined,
          ),
        ),
      ),
  ).pipe(Effect.orDie);
  for (const row of rows)
    yield* Effect.gen(function* () {
      if (!(yield* failVersion(row.id, "Загрузка брошена", row.s3UploadId)))
        return;
      if (row.s3UploadId !== null)
        yield* store.abort(row.objectKey, row.s3UploadId);
      yield* store.deleteObject(row.objectKey);
    }).pipe(
      logFailure("Abandoned own game upload cleanup failed", {
        versionId: row.id,
      }),
    );
});

export class PackageVerifier extends Context.Service<
  PackageVerifier,
  PackageVerifierShape
>()("@cg/api/PackageVerifier") {
  /** Проходы без циклов: `Db` и хранилище захвачены, часы — из вызывающего. */
  static readonly make: Effect.Effect<
    PackageVerifierShape,
    never,
    Db | PackageStore
  > = Effect.gen(function* () {
    const db = yield* Db;
    const store = yield* PackageStore;
    const provide = <A>(effect: Effect.Effect<A, never, Db | PackageStore>) =>
      effect.pipe(
        Effect.provideService(Db, db),
        Effect.provideService(PackageStore, store),
      );
    return {
      verify: provide(
        verify.pipe(logFailure("Own game package verify pass failed")),
      ),
      sweep: provide(
        sweep.pipe(logFailure("Own game upload sweep pass failed")),
      ),
    };
  });

  static readonly layer: Layer.Layer<
    PackageVerifier,
    never,
    Db | PackageStore
  > = Layer.effect(
    PackageVerifier,
    Effect.gen(function* () {
      const verifier = yield* PackageVerifier.make;
      // Без ключей S3 загрузки не стартуют, и проходить нечего.
      if ((yield* PackageStore).configured) {
        yield* verifier.verify.pipe(
          Effect.repeat(Schedule.spaced("10 seconds")),
          Effect.forkScoped,
        );
        yield* verifier.sweep.pipe(
          Effect.repeat(Schedule.spaced("1 hour")),
          Effect.forkScoped,
        );
      }
      return verifier;
    }),
  );
}
