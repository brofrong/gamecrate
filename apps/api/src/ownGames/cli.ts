// Ручная выкладка версии «Из ящика» из контейнера api, мимо админки (большие архивы с сервера):
//   docker exec -i cg-api cg-app own-games add-version --slug <slug> \
//     [--version <v>] [--command <c>] [--sha256 <hex>] --format tar.gz < archive
// Архив читается из stdin частями и уходит в multipart S3; версия сразу готовая и текущая.
// Оборванный ssh даёт stdin обычный EOF: с --sha256 обрезок не станет версией.
import { parseArgs } from "node:util";
import { Db, ownGames, ownGameVersions } from "@cg/db";
import {
  OWN_ARCHIVE_MAX_BYTES,
  OwnArchiveFormat,
  OwnGameCommand,
  OwnGameVersion,
} from "@cg/rpc";
import { BunRuntime } from "@effect/platform-bun";
import { and, eq, isNull } from "drizzle-orm";
import { Clock, Data, Effect, Layer, Schema, Stream } from "effect";
import { PackageStore, packageKey } from "./PackageStore";
import { insertVersion, UploadPartBytes } from "./uploads";

export class CliError extends Data.TaggedError("CliError")<{
  readonly message: string;
}> {}

export type AddVersionOptions = {
  readonly slug: string;
  readonly version?: string;
  readonly command: string;
  readonly format: OwnArchiveFormat;
  readonly sha256?: string;
};

export type AddedVersion = {
  readonly appId: number;
  readonly version: string;
  readonly sha256: string;
  readonly sizeBytes: number;
};

const fail = (message: string) => Effect.fail(new CliError({ message }));

/** Части по `UploadPartBytes`; новый буфер на каждую часть: хранилище может держать ссылку. */
const uploadParts = (
  input: Stream.Stream<Uint8Array>,
  objectKey: string,
  uploadId: string,
) =>
  Effect.gen(function* () {
    const store = yield* PackageStore;
    const partBytes = yield* UploadPartBytes;
    const hasher = new Bun.CryptoHasher("sha256");
    let buffer = new Uint8Array(partBytes);
    let filled = 0;
    let n = 0;
    let sizeBytes = 0;
    const flush = Effect.suspend(() => {
      n += 1;
      const part = filled === partBytes ? buffer : buffer.slice(0, filled);
      buffer = new Uint8Array(partBytes);
      filled = 0;
      return store.putPart(objectKey, uploadId, n, part);
    });
    yield* input.pipe(
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          sizeBytes += chunk.byteLength;
          if (sizeBytes > OWN_ARCHIVE_MAX_BYTES)
            return yield* fail(
              `архив больше ${OWN_ARCHIVE_MAX_BYTES} Б — такие не принимаем`,
            );
          hasher.update(chunk);
          let offset = 0;
          while (offset < chunk.byteLength) {
            const take = Math.min(
              partBytes - filled,
              chunk.byteLength - offset,
            );
            buffer.set(chunk.subarray(offset, offset + take), filled);
            filled += take;
            offset += take;
            if (filled === partBytes) yield* flush;
          }
        }),
      ),
    );
    if (filled > 0) yield* flush;
    return { sha256: hasher.digest("hex"), sizeBytes };
  });

export const addVersion = (
  options: AddVersionOptions,
  input: Stream.Stream<Uint8Array>,
): Effect.Effect<AddedVersion, CliError, Db | PackageStore> =>
  Effect.gen(function* () {
    const store = yield* PackageStore;
    if (!store.configured)
      return yield* fail(
        "хранилище пакетов не настроено: задайте OWN_GAMES_S3_ACCESS_KEY и OWN_GAMES_S3_SECRET_KEY",
      );
    if (
      options.version !== undefined &&
      !Schema.is(OwnGameVersion)(options.version)
    )
      return yield* fail(
        `версия «${options.version}»: только латиница, цифры, «.», «_», «-», до 64 знаков`,
      );
    if (!Schema.is(OwnGameCommand)(options.command))
      return yield* fail(`команда «${options.command}» не подходит`);
    if (options.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(options.sha256))
      return yield* fail(
        `SHA-256 «${options.sha256}»: нужны 64 шестнадцатеричных знака в нижнем регистре`,
      );
    const db = yield* Db;
    const [game] = yield* db
      .select({ appId: ownGames.appId })
      .from(ownGames)
      .where(and(eq(ownGames.slug, options.slug), isNull(ownGames.deletingAt)))
      .pipe(Effect.orDie);
    if (game === undefined)
      return yield* fail(`игры «${options.slug}» нет (или она удаляется)`);
    const versionTaken = `у игры «${options.slug}» уже есть версия «${options.version}»`;
    // Проверка до загрузки: иначе отказ узнали бы только после гигабайт stdin.
    if (options.version !== undefined) {
      const [taken] = yield* db
        .select({ id: ownGameVersions.id })
        .from(ownGameVersions)
        .where(
          and(
            eq(ownGameVersions.appId, game.appId),
            eq(ownGameVersions.version, options.version),
          ),
        )
        .pipe(Effect.orDie);
      if (taken !== undefined) return yield* fail(versionTaken);
    }
    const versionId = crypto.randomUUID();
    const objectKey = packageKey(game.appId, versionId, options.format);
    const uploadId = yield* store.createUpload(objectKey);
    const uploaded = yield* Effect.gen(function* () {
      const result = yield* uploadParts(input, objectKey, uploadId);
      if (result.sizeBytes === 0)
        return yield* fail("архив пуст: stdin ничего не прислал");
      if (options.sha256 !== undefined && result.sha256 !== options.sha256)
        return yield* fail(
          `архив дошёл не целиком: SHA-256 ${result.sha256} (${result.sizeBytes} Б) вместо ${options.sha256}`,
        );
      const parts = yield* store.listParts(objectKey, uploadId);
      yield* store.complete(objectKey, uploadId, parts);
      return result;
    }).pipe(Effect.onError(() => store.abort(objectKey, uploadId)));
    const inserted = yield* insertVersion({
      id: versionId,
      appId: game.appId,
      ...(options.version === undefined ? {} : { version: options.version }),
      objectKey,
      format: options.format,
      fileName: `${options.slug}.${options.format}`,
      sizeBytes: uploaded.sizeBytes,
      command: options.command,
      state: "ready",
      sha256: uploaded.sha256,
      uploadedAt: new Date(yield* Clock.currentTimeMillis),
    });
    if (typeof inserted === "string") {
      yield* store.deleteObject(objectKey);
      return yield* fail(
        inserted === "versionTaken"
          ? versionTaken
          : `игры «${options.slug}» нет (или она удаляется)`,
      );
    }
    return {
      appId: game.appId,
      version: inserted.version,
      sha256: uploaded.sha256,
      sizeBytes: uploaded.sizeBytes,
    };
  });

const usage =
  "использование: cg-app own-games add-version --slug <slug> [--version <v>] [--command <c>] [--sha256 <hex>] --format <tar.gz|tar.zst|zip> < архив";

const main = Effect.fnUntraced(function* (args: readonly string[]) {
  const { positionals, values } = yield* Effect.try({
    try: () =>
      parseArgs({
        args: [...args],
        allowPositionals: true,
        options: {
          slug: { type: "string" },
          version: { type: "string" },
          command: { type: "string", default: "" },
          format: { type: "string" },
          sha256: { type: "string" },
        },
      }),
    catch: (error) => new CliError({ message: `${String(error)}\n${usage}` }),
  });
  if (positionals[0] !== "add-version" || values.slug === undefined)
    return yield* fail(usage);
  const format = values.format;
  if (!Schema.is(OwnArchiveFormat)(format)) return yield* fail(usage);
  const stdin = Stream.fromReadableStream({
    evaluate: () => Bun.stdin.stream(),
    onError: (error) => error,
  }).pipe(Stream.orDie);
  const added = yield* addVersion(
    {
      slug: values.slug,
      ...(values.version === undefined ? {} : { version: values.version }),
      command: values.command,
      format,
      ...(values.sha256 === undefined ? {} : { sha256: values.sha256 }),
    },
    stdin,
  );
  yield* Effect.sync(() =>
    console.log(
      `${added.appId} ${added.version} ${added.sha256} ${added.sizeBytes}`,
    ),
  );
});

export const runCli = (args: readonly string[]): void =>
  BunRuntime.runMain(
    main(args).pipe(
      Effect.provide(Layer.mergeAll(PackageStore.layer, Db.layer)),
      Effect.catchTag("CliError", (error) =>
        Effect.sync(() => {
          console.error(error.message);
          process.exit(1);
        }),
      ),
    ),
  );
