// Версии пакета игры «Из ящика»: загрузка архива частями в multipart S3 и строка версии.
// Пока multipart открыт, версия `uploading` с `s3UploadId`; после сборки частей — `uploadedAt`,
// и дальше её проверяет и делает текущей `PackageVerifier`.
import { Db, ownGameOf, ownGames, ownGameVersions } from "@cg/db";
import {
  OWN_ARCHIVE_MAX_BYTES,
  OWN_UPLOAD_PART_BYTES,
  type OwnArchiveFormat,
  ownArchiveFormatOf,
} from "@cg/rpc";
import { and, eq, gt, isNotNull, isNull, max, notExists } from "drizzle-orm";
import { Clock, Context, Effect } from "effect";
import { isUuid, violatedConstraint } from "../dbErrors";
import { PackageStore, packageKey } from "./PackageStore";

const VERSION_UNIQUE_CONSTRAINT = "own_game_versions_app_version_key";

/** Размер части загрузки; тесты подменяют на килобайт, чтобы не гонять мегабайты. */
export const UploadPartBytes = Context.Reference<number>(
  "@cg/api/UploadPartBytes",
  { defaultValue: () => OWN_UPLOAD_PART_BYTES },
);

export const partCount = (sizeBytes: number, partBytes: number): number =>
  Math.ceil(sizeBytes / partBytes);

/** Ожидаемый размер части `n` (с 1): все по `partBytes`, последняя — остаток. */
export const partSize = (
  sizeBytes: number,
  partBytes: number,
  n: number,
): number =>
  n < partCount(sizeBytes, partBytes)
    ? partBytes
    : sizeBytes - (n - 1) * partBytes;

type VersionState = (typeof ownGameVersions.$inferSelect)["state"];

const versionRow = (versionId: string) =>
  Effect.gen(function* () {
    if (!isUuid(versionId)) return undefined;
    const db = yield* Db;
    const [row] = yield* db
      .select({
        appId: ownGameVersions.appId,
        objectKey: ownGameVersions.objectKey,
        fileName: ownGameVersions.fileName,
        sizeBytes: ownGameVersions.sizeBytes,
        state: ownGameVersions.state,
        s3UploadId: ownGameVersions.s3UploadId,
        uploadedAt: ownGameVersions.uploadedAt,
      })
      .from(ownGameVersions)
      .where(eq(ownGameVersions.id, versionId));
    return row;
  }).pipe(Effect.orDie);

/**
 * Делает версию текущей, если текущая готовая версия игры не новее по `seq`. Текущая без
 * готовой строки версии (SoH до переноса пакета) уступает любой. Только внутри транзакции,
 * где версия уже `ready`.
 */
const promoteIfNewer = (version: {
  readonly appId: number;
  readonly seq: number;
  readonly version: string;
}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const newerReady = db
      .select({ id: ownGameVersions.id })
      .from(ownGameVersions)
      .where(
        and(
          eq(ownGameVersions.appId, ownGames.appId),
          eq(ownGameVersions.version, ownGames.version),
          eq(ownGameVersions.state, "ready"),
          gt(ownGameVersions.seq, version.seq),
        ),
      );
    yield* db
      .update(ownGames)
      .set({ version: version.version })
      .where(and(eq(ownGames.appId, version.appId), notExists(newerReady)));
  });

export type NewVersion = {
  readonly id: string;
  readonly appId: number;
  /** Нет — `String(seq)` (или следующее свободное число, если имя занято). */
  readonly version?: string;
  readonly objectKey: string;
  readonly format: OwnArchiveFormat;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly command: string;
  readonly state: Extract<VersionState, "uploading" | "ready">;
  readonly s3UploadId?: string;
  readonly sha256?: string;
  readonly uploadedAt?: Date;
};

/**
 * Строка версии со следующим `seq` под блокировкой строки игры (два старта загрузки не возьмут
 * один `seq`). Готовая версия сразу становится текущей, если она новее.
 */
export const insertVersion = (
  input: NewVersion,
): Effect.Effect<
  | { readonly seq: number; readonly version: string }
  | "notFound"
  | "versionTaken",
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .transaction(() =>
        Effect.gen(function* () {
          const [game] = yield* db
            .select({ appId: ownGames.appId })
            .from(ownGames)
            .where(
              and(eq(ownGames.appId, input.appId), isNull(ownGames.deletingAt)),
            )
            .for("update");
          if (game === undefined) return "notFound" as const;
          const [top] = yield* db
            .select({ seq: max(ownGameVersions.seq) })
            .from(ownGameVersions)
            .where(eq(ownGameVersions.appId, input.appId));
          let seq = (top?.seq ?? 0) + 1;
          let version = input.version;
          if (version === undefined) {
            // Имя из CLI (`--version 5`) могло занять число, до которого дорос `seq`.
            const taken = new Set(
              (yield* db
                .select({ version: ownGameVersions.version })
                .from(ownGameVersions)
                .where(eq(ownGameVersions.appId, input.appId))).map(
                (row) => row.version,
              ),
            );
            while (taken.has(String(seq))) seq += 1;
            version = String(seq);
          }
          // Время из `Clock`, а не `defaultNow()`: по нему же уборка брошенных загрузок.
          const createdAt = new Date(yield* Clock.currentTimeMillis);
          yield* db.insert(ownGameVersions).values({
            id: input.id,
            appId: input.appId,
            seq,
            version,
            objectKey: input.objectKey,
            format: input.format,
            fileName: input.fileName,
            sizeBytes: input.sizeBytes,
            command: input.command,
            state: input.state,
            s3UploadId: input.s3UploadId ?? null,
            sha256: input.sha256 ?? null,
            uploadedAt: input.uploadedAt ?? null,
            createdAt,
          });
          if (input.state === "ready")
            yield* promoteIfNewer({ appId: input.appId, seq, version });
          return { seq, version };
        }),
      )
      .pipe(
        Effect.catch((error) =>
          violatedConstraint(error) === VERSION_UNIQUE_CONSTRAINT
            ? Effect.succeed("versionTaken" as const)
            : Effect.die(error),
        ),
      );
  });

/**
 * Проверенная собранная версия → `ready` и, если новее, текущая. Строка игры блокируется, как в
 * `insertVersion`, чтобы CLI и проверка не повысили версии вперемешку. `false` — версию уже
 * отменили или убрали.
 */
export const markReady = (
  versionId: string,
  sha256: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const [owner] = yield* db
          .select({ appId: ownGameVersions.appId })
          .from(ownGameVersions)
          .where(eq(ownGameVersions.id, versionId));
        if (owner === undefined) return false;
        yield* db
          .select({ appId: ownGames.appId })
          .from(ownGames)
          .where(eq(ownGames.appId, owner.appId))
          .for("update");
        const [ready] = yield* db
          .update(ownGameVersions)
          .set({ state: "ready", sha256, error: null })
          .where(
            and(
              eq(ownGameVersions.id, versionId),
              eq(ownGameVersions.state, "uploading"),
              isNotNull(ownGameVersions.uploadedAt),
            ),
          )
          .returning({
            appId: ownGameVersions.appId,
            seq: ownGameVersions.seq,
            version: ownGameVersions.version,
          });
        if (ready === undefined) return false;
        yield* promoteIfNewer(ready);
        return true;
      }),
    );
  }).pipe(Effect.orDie);

export const startUpload = (input: {
  readonly appId: number;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly command: string;
}): Effect.Effect<
  | { readonly versionId: string; readonly partBytes: number }
  | "notFound"
  | "tooLarge"
  | "badFormat",
  never,
  Db | PackageStore
> =>
  Effect.gen(function* () {
    const format = ownArchiveFormatOf(input.fileName);
    if (format === undefined) return "badFormat" as const;
    if (input.sizeBytes > OWN_ARCHIVE_MAX_BYTES) return "tooLarge" as const;
    const game = yield* ownGameOf(input.appId);
    if (game === undefined || game.deletingAt !== null)
      return "notFound" as const;
    const store = yield* PackageStore;
    const partBytes = yield* UploadPartBytes;
    const versionId = crypto.randomUUID();
    const objectKey = packageKey(input.appId, versionId, format);
    const uploadId = yield* store.createUpload(objectKey);
    const inserted = yield* insertVersion({
      id: versionId,
      appId: input.appId,
      objectKey,
      format,
      fileName: input.fileName,
      sizeBytes: input.sizeBytes,
      command: input.command,
      state: "uploading",
      s3UploadId: uploadId,
    });
    if (typeof inserted === "string") {
      yield* store.abort(objectKey, uploadId);
      return "notFound" as const;
    }
    return { versionId, partBytes };
  });

/** Куда писать часть: открытая загрузка версии; `notUploading` — уже собрана или брошена. */
export const uploadTarget = (
  versionId: string,
): Effect.Effect<
  | {
      readonly objectKey: string;
      readonly s3UploadId: string;
      readonly sizeBytes: number;
    }
  | "notFound"
  | "notUploading",
  never,
  Db
> =>
  Effect.map(versionRow(versionId), (row) => {
    if (row === undefined) return "notFound" as const;
    if (row.state !== "uploading" || row.s3UploadId === null)
      return "notUploading" as const;
    return {
      objectKey: row.objectKey,
      s3UploadId: row.s3UploadId,
      sizeBytes: row.sizeBytes,
    };
  });

export const uploadStatus = (
  versionId: string,
): Effect.Effect<
  | {
      readonly parts: ReadonlyArray<number>;
      readonly partBytes: number;
      readonly sizeBytes: number;
      readonly fileName: string;
    }
  | "notFound",
  never,
  Db | PackageStore
> =>
  Effect.gen(function* () {
    const row = yield* versionRow(versionId);
    if (
      row === undefined ||
      row.state !== "uploading" ||
      row.s3UploadId === null
    )
      return "notFound" as const;
    const store = yield* PackageStore;
    const parts = yield* store.listParts(row.objectKey, row.s3UploadId);
    return {
      parts: parts.map((part) => part.n),
      partBytes: yield* UploadPartBytes,
      sizeBytes: row.sizeBytes,
      fileName: row.fileName,
    };
  });

/** Повтор после успешного закрытия — тоже `ok`; брошенная или отменённая — `notFound`. */
export const completeUpload = (
  versionId: string,
  now: Date,
): Effect.Effect<
  "ok" | "missingParts" | "notFound",
  never,
  Db | PackageStore
> =>
  Effect.gen(function* () {
    const row = yield* versionRow(versionId);
    if (row === undefined || row.state === "failed") return "notFound" as const;
    if (row.state === "ready" || row.s3UploadId === null) return "ok" as const;
    const store = yield* PackageStore;
    const partBytes = yield* UploadPartBytes;
    const count = partCount(row.sizeBytes, partBytes);
    const parts = (yield* store.listParts(
      row.objectKey,
      row.s3UploadId,
    )).filter((part) => part.n <= count);
    if (parts.length < count) return "missingParts" as const;
    yield* store.complete(row.objectKey, row.s3UploadId, parts);
    const db = yield* Db;
    yield* db
      .update(ownGameVersions)
      .set({ uploadedAt: now, s3UploadId: null })
      .where(
        and(
          eq(ownGameVersions.id, versionId),
          eq(ownGameVersions.state, "uploading"),
          eq(ownGameVersions.s3UploadId, row.s3UploadId),
        ),
      )
      .pipe(Effect.orDie);
    return "ok" as const;
  });

/**
 * Версия → `failed`, загрузка в S3 отменяется, собранный объект удаляется. Порядок — сначала
 * база: часть, пришедшая после отмены, получит 409, а `completeUpload` в гонке упрётся в
 * отменённую загрузку.
 */
export const cancelUpload = (
  versionId: string,
): Effect.Effect<"ok", never, Db | PackageStore> =>
  Effect.gen(function* () {
    const row = yield* versionRow(versionId);
    if (row === undefined || row.state !== "uploading") return "ok" as const;
    const db = yield* Db;
    const cancelled = yield* db
      .update(ownGameVersions)
      .set({ state: "failed", error: "Загрузка отменена", s3UploadId: null })
      .where(
        and(
          eq(ownGameVersions.id, versionId),
          eq(ownGameVersions.state, "uploading"),
        ),
      )
      .returning({ id: ownGameVersions.id })
      .pipe(Effect.orDie);
    if (cancelled.length === 0) return "ok" as const;
    const store = yield* PackageStore;
    if (row.s3UploadId !== null)
      yield* store.abort(row.objectKey, row.s3UploadId);
    yield* store.deleteObject(row.objectKey);
    return "ok" as const;
  });
