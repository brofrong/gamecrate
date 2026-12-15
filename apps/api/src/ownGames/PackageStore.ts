// Бакет `cg-own-games` в `cg-rustfs` (S3, path-style): архивы версий игр «Из ящика» и картинки
// карточек. Целые объекты читает и пишет `Bun.S3Client`; у него нет низкоуровневого multipart
// (номер части, ListParts, Complete, ListMultipartUploads), поэтому загрузка частями идёт
// запросами, подписанными `aws4fetch`. Ошибки S3 — дефекты.
import type { OwnArchiveFormat } from "@cg/rpc";
import { AwsClient } from "aws4fetch";
import { Clock, Context, Effect, Layer, Option, Redacted } from "effect";
import { ownGamesStoreConfig } from "../config";
import {
  completeBody,
  parseCreateUpload,
  parseListParts,
  parseListUploads,
  type S3Part,
  s3ErrorCode,
} from "./s3Xml";

export type UploadedPart = S3Part;

export type PackageObject = {
  readonly bytes: Uint8Array;
  readonly type: string;
};

export interface PackageStoreShape {
  /** `false` — ключей S3 нет, любое обращение к хранилищу — дефект. */
  readonly configured: boolean;
  /** Начать multipart-загрузку; ответ — `uploadId`. */
  readonly createUpload: (key: string) => Effect.Effect<string>;
  /** Записать часть `n` (с 1); повтор той же части перезаписывает её. */
  readonly putPart: (
    key: string,
    uploadId: string,
    n: number,
    bytes: Uint8Array,
  ) => Effect.Effect<void>;
  /** Уже записанные части по возрастанию номера (все страницы ListParts). */
  readonly listParts: (
    key: string,
    uploadId: string,
  ) => Effect.Effect<ReadonlyArray<UploadedPart>>;
  readonly complete: (
    key: string,
    uploadId: string,
    parts: ReadonlyArray<{ readonly n: number; readonly etag: string }>,
  ) => Effect.Effect<void>;
  /** Отменить загрузку; уже отменённая или завершённая — не ошибка. */
  readonly abort: (key: string, uploadId: string) => Effect.Effect<void>;
  /** Незавершённые загрузки, начатые раньше `olderThan`. */
  readonly staleUploads: (
    olderThan: Date,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly key: string; readonly uploadId: string }>
  >;
  /** SHA-256 (hex) и размер объекта, читая его потоком. */
  readonly hash: (
    key: string,
  ) => Effect.Effect<{ readonly sha256: string; readonly sizeBytes: number }>;
  readonly putObject: (
    key: string,
    bytes: Uint8Array,
    type: string,
  ) => Effect.Effect<void>;
  /** Объект потоком с `content-type` и `content-length`; `undefined` — его нет. */
  readonly getObject: (key: string) => Effect.Effect<Response | undefined>;
  readonly deleteObject: (key: string) => Effect.Effect<void>;
  /** Префикс — каталог с `/` на конце: пустой или без `/` задел бы чужие объекты. */
  readonly deletePrefix: (prefix: string) => Effect.Effect<void>;
}

const checkedPrefix = (prefix: string): Effect.Effect<string> =>
  prefix.length > 1 && prefix.endsWith("/")
    ? Effect.succeed(prefix)
    : Effect.die(
        new Error(`S3 deletePrefix: недопустимый префикс "${prefix}"`),
      );

export const packageKey = (
  appId: number,
  versionId: string,
  format: OwnArchiveFormat,
): string => `packages/${appId}/${versionId}.${format}`;

/** Ключ картинки по имени файла из карточки (`OWN_IMAGE_FILE`). */
export const imageFileKey = (appId: number, file: string): string =>
  `images/${appId}/${file}`;

/** Имя картинки — начало её SHA-256: при замене меняется адрес, и кеш браузера не мешает. */
export const imageKey = (appId: number, sha256: string): string =>
  imageFileKey(appId, `${sha256.slice(0, 16)}.jpg`);

/** Чем api отправляет подписанные запросы multipart; тесты подменяют фейковым S3. */
export const S3Fetch = Context.Reference<
  (request: Request) => Promise<Response>
>("@cg/api/S3Fetch", { defaultValue: () => (request) => fetch(request) });

export type PackageStoreOptions = {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKey: Redacted.Redacted<string>;
  readonly secretKey: Redacted.Redacted<string>;
};

const s3Promise = <A>(
  operation: string,
  run: (signal: AbortSignal) => Promise<A>,
): Effect.Effect<A> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new Error(
        `S3 ${operation}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      ),
  }).pipe(Effect.orDie);

/** У Bun «объекта нет» — `S3Error` с кодом `NoSuchKey` (GET) или `NotFound` (HEAD без тела). */
const isMissing = (cause: unknown): boolean => {
  const code = (cause as { code?: unknown } | null)?.code;
  return code === "NoSuchKey" || code === "NotFound";
};

/** Тело запроса принимает только память на `ArrayBuffer`; `SharedArrayBuffer` копируем. */
const bodyOf = (bytes: Uint8Array): Uint8Array<ArrayBuffer> =>
  bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes.slice();

const encodeKey = (key: string): string =>
  key.split("/").map(encodeURIComponent).join("/");

/** Запрос как у AWS SDK: `?uploads` без значения, остальные параметры в заданном порядке. */
const queryString = (
  params: ReadonlyArray<readonly [string, string | undefined]>,
): string =>
  params
    .filter((pair): pair is readonly [string, string] => pair[1] !== undefined)
    .map(([name, value]) =>
      value === ""
        ? encodeURIComponent(name)
        : `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
    )
    .join("&");

const make = (
  options: PackageStoreOptions,
  s3Fetch: (request: Request) => Promise<Response>,
): PackageStoreShape => {
  const accessKeyId = Redacted.value(options.accessKey);
  const secretAccessKey = Redacted.value(options.secretKey);
  const client = new Bun.S3Client({
    endpoint: options.endpoint,
    bucket: options.bucket,
    accessKeyId,
    secretAccessKey,
    virtualHostedStyle: false,
  });
  // По хосту `cg-rustfs` aws4fetch регион не угадает; у RustFS по умолчанию us-east-1.
  const aws = new AwsClient({
    accessKeyId,
    secretAccessKey,
    service: "s3",
    region: "us-east-1",
  });
  const bucketUrl = `${options.endpoint}/${encodeURIComponent(options.bucket)}`;
  const urlOf = (
    key: string | undefined,
    params: ReadonlyArray<readonly [string, string | undefined]>,
  ) =>
    `${key === undefined ? bucketUrl : `${bucketUrl}/${encodeKey(key)}`}?${queryString(params)}`;

  /** Подписанный запрос; ответ с ошибкой (в том числе 200 с `<Error>`) — дефект, кроме `allowed`. */
  const signed = (
    operation: string,
    url: string,
    init: {
      readonly method: string;
      readonly body?: Uint8Array<ArrayBuffer> | string;
    },
    allowed?: string,
  ): Effect.Effect<string> =>
    s3Promise(operation, async (signal) => {
      const response = await s3Fetch(
        await aws.sign(url, {
          method: init.method,
          signal,
          ...(init.body === undefined ? {} : { body: init.body }),
        }),
      );
      const text = await response.text();
      const code = s3ErrorCode(text);
      if (response.ok && code === undefined) return text;
      if (code !== undefined && code === allowed) return text;
      throw new Error(`HTTP ${response.status} ${code ?? ""}`.trim());
    });

  return {
    configured: true,
    createUpload: (key) =>
      signed("CreateMultipartUpload", urlOf(key, [["uploads", ""]]), {
        method: "POST",
      }).pipe(
        Effect.flatMap((text) => {
          const uploadId = parseCreateUpload(text);
          return uploadId === undefined
            ? Effect.die(new Error("S3 CreateMultipartUpload: нет UploadId"))
            : Effect.succeed(uploadId);
        }),
      ),
    putPart: (key, uploadId, n, bytes) =>
      signed(
        "UploadPart",
        urlOf(key, [
          ["partNumber", String(n)],
          ["uploadId", uploadId],
        ]),
        { method: "PUT", body: bodyOf(bytes) },
      ).pipe(Effect.asVoid),
    listParts: (key, uploadId) =>
      Effect.gen(function* () {
        const parts: UploadedPart[] = [];
        let marker: string | undefined;
        for (;;) {
          const page = parseListParts(
            yield* signed(
              "ListParts",
              urlOf(key, [
                ["uploadId", uploadId],
                ["part-number-marker", marker],
              ]),
              { method: "GET" },
            ),
          );
          parts.push(...page.parts);
          if (!page.isTruncated) return parts.sort((a, b) => a.n - b.n);
          const next = page.nextPartNumberMarker;
          // без сдвига маркера опрос зациклится, а обрыв дал бы неполный список
          if (next === undefined || next === marker)
            return yield* Effect.die(
              new Error(
                "S3 ListParts: обрезанная страница без следующего маркера",
              ),
            );
          marker = next;
        }
      }),
    complete: (key, uploadId, parts) =>
      signed("CompleteMultipartUpload", urlOf(key, [["uploadId", uploadId]]), {
        method: "POST",
        body: completeBody(parts),
      }).pipe(Effect.asVoid),
    abort: (key, uploadId) =>
      signed(
        "AbortMultipartUpload",
        urlOf(key, [["uploadId", uploadId]]),
        { method: "DELETE" },
        "NoSuchUpload",
      ).pipe(Effect.asVoid),
    staleUploads: (olderThan) =>
      Effect.gen(function* () {
        const stale: Array<{ key: string; uploadId: string }> = [];
        let keyMarker: string | undefined;
        let uploadIdMarker: string | undefined;
        for (;;) {
          const page = parseListUploads(
            yield* signed(
              "ListMultipartUploads",
              urlOf(undefined, [
                ["uploads", ""],
                ["key-marker", keyMarker],
                ["upload-id-marker", uploadIdMarker],
              ]),
              { method: "GET" },
            ),
          );
          for (const upload of page.uploads)
            if (upload.initiated.getTime() < olderThan.getTime())
              stale.push({ key: upload.key, uploadId: upload.uploadId });
          if (!page.isTruncated) return stale;
          if (
            page.nextKeyMarker === undefined ||
            (page.nextKeyMarker === keyMarker &&
              page.nextUploadIdMarker === uploadIdMarker)
          )
            return yield* Effect.die(
              new Error(
                "S3 ListMultipartUploads: обрезанная страница без следующего маркера",
              ),
            );
          keyMarker = page.nextKeyMarker;
          uploadIdMarker = page.nextUploadIdMarker;
        }
      }),
    hash: (key) =>
      s3Promise("hash", async (signal) => {
        const hasher = new Bun.CryptoHasher("sha256");
        let sizeBytes = 0;
        for await (const chunk of client.file(key).stream()) {
          if (signal.aborted) throw signal.reason;
          hasher.update(chunk);
          sizeBytes += chunk.byteLength;
        }
        return { sha256: hasher.digest("hex"), sizeBytes };
      }),
    putObject: (key, bytes, type) =>
      s3Promise("putObject", () => client.write(key, bytes, { type })).pipe(
        Effect.asVoid,
      ),
    getObject: (key) =>
      s3Promise("getObject", async () => {
        const file = client.file(key);
        const stat = await file.stat().catch((cause: unknown) => {
          if (isMissing(cause)) return undefined;
          throw cause;
        });
        if (stat === undefined) return undefined;
        return new Response(file.stream(), {
          headers: {
            "content-type": stat.type,
            "content-length": String(stat.size),
            etag: stat.etag,
          },
        });
      }),
    deleteObject: (key) => s3Promise("deleteObject", () => client.delete(key)),
    deletePrefix: (prefix) =>
      Effect.flatMap(checkedPrefix(prefix), (prefix) =>
        s3Promise("deletePrefix", async () => {
          // сначала весь список, потом удаление: удаление между страницами может сдвинуть продолжение
          const keys: string[] = [];
          let continuationToken: string | undefined;
          do {
            const page = await client.list(
              continuationToken === undefined
                ? { prefix }
                : { prefix, continuationToken },
            );
            for (const object of page.contents ?? []) keys.push(object.key);
            continuationToken = page.isTruncated
              ? page.nextContinuationToken
              : undefined;
          } while (continuationToken !== undefined);
          for (const key of keys) await client.delete(key);
        }),
      ),
  };
};

const notConfigured = Effect.die(
  new Error(
    "хранилище пакетов не настроено (OWN_GAMES_S3_ACCESS_KEY/OWN_GAMES_S3_SECRET_KEY)",
  ),
);

const md5Etag = (bytes: Uint8Array) =>
  `"${new Bun.CryptoHasher("md5").update(bytes).digest("hex")}"`;

export class PackageStore extends Context.Service<
  PackageStore,
  PackageStoreShape
>()("@cg/api/PackageStore") {
  /** Без ключей S3 api стартует, а любое обращение к хранилищу — дефект. */
  static readonly none: Layer.Layer<PackageStore> = Layer.succeed(
    PackageStore,
    {
      configured: false,
      createUpload: () => notConfigured,
      putPart: () => notConfigured,
      listParts: () => notConfigured,
      complete: () => notConfigured,
      abort: () => notConfigured,
      staleUploads: () => notConfigured,
      hash: () => notConfigured,
      putObject: () => notConfigured,
      getObject: () => notConfigured,
      deleteObject: () => notConfigured,
      deletePrefix: () => notConfigured,
    },
  );

  static readonly layer: Layer.Layer<PackageStore> = Layer.unwrap(
    Effect.gen(function* () {
      const config = yield* Effect.orDie(ownGamesStoreConfig);
      if (Option.isNone(config.credentials)) return PackageStore.none;
      const s3Fetch = yield* S3Fetch;
      return Layer.succeed(
        PackageStore,
        make(
          {
            endpoint: config.endpoint,
            bucket: config.bucket,
            accessKey: config.credentials.value.accessKey,
            secretKey: config.credentials.value.secretKey,
          },
          s3Fetch,
        ),
      );
    }),
  );

  /** Хранилище в памяти: объекты в `objects`, незавершённые загрузки — внутри слоя. */
  static readonly test = (
    objects: Map<string, PackageObject>,
  ): Layer.Layer<PackageStore> => {
    const uploads = new Map<
      string,
      {
        readonly key: string;
        readonly initiated: number;
        readonly parts: Map<number, Uint8Array>;
      }
    >();
    const uploadOf = (key: string, uploadId: string) => {
      const upload = uploads.get(uploadId);
      return upload === undefined || upload.key !== key
        ? Effect.die(new Error(`S3: NoSuchUpload ${uploadId}`))
        : Effect.succeed(upload);
    };
    return Layer.succeed(PackageStore, {
      configured: true,
      createUpload: (key) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((initiated) => {
            const uploadId = crypto.randomUUID();
            uploads.set(uploadId, { key, initiated, parts: new Map() });
            return uploadId;
          }),
        ),
      putPart: (key, uploadId, n, bytes) =>
        uploadOf(key, uploadId).pipe(
          Effect.map((upload) => {
            upload.parts.set(n, bytes.slice());
          }),
        ),
      listParts: (key, uploadId) =>
        uploadOf(key, uploadId).pipe(
          Effect.map((upload) =>
            [...upload.parts]
              .sort(([a], [b]) => a - b)
              .map(([n, bytes]) => ({
                n,
                size: bytes.length,
                etag: md5Etag(bytes),
              })),
          ),
        ),
      complete: (key, uploadId, parts) =>
        uploadOf(key, uploadId).pipe(
          Effect.flatMap((upload) => {
            const chunks: Uint8Array[] = [];
            for (const part of [...parts].sort((a, b) => a.n - b.n)) {
              const bytes = upload.parts.get(part.n);
              if (bytes === undefined || md5Etag(bytes) !== part.etag)
                return Effect.die(new Error(`S3: InvalidPart ${part.n}`));
              chunks.push(bytes);
            }
            objects.set(key, {
              bytes: Buffer.concat(chunks),
              type: "application/octet-stream",
            });
            uploads.delete(uploadId);
            return Effect.void;
          }),
        ),
      abort: (_key, uploadId) =>
        Effect.sync(() => {
          uploads.delete(uploadId);
        }),
      staleUploads: (olderThan) =>
        Effect.sync(() =>
          [...uploads]
            .filter(([, upload]) => upload.initiated < olderThan.getTime())
            .map(([uploadId, upload]) => ({ key: upload.key, uploadId })),
        ),
      hash: (key) => {
        const object = objects.get(key);
        if (object === undefined)
          return Effect.die(new Error(`S3: NoSuchKey ${key}`));
        return Effect.succeed({
          sha256: new Bun.CryptoHasher("sha256")
            .update(object.bytes)
            .digest("hex"),
          sizeBytes: object.bytes.length,
        });
      },
      putObject: (key, bytes, type) =>
        Effect.sync(() => {
          objects.set(key, { bytes: bytes.slice(), type });
        }),
      getObject: (key) =>
        Effect.sync(() => {
          const object = objects.get(key);
          if (object === undefined) return undefined;
          return new Response(new Blob([object.bytes.slice()]), {
            headers: {
              "content-type": object.type,
              "content-length": String(object.bytes.length),
            },
          });
        }),
      deleteObject: (key) =>
        Effect.sync(() => {
          objects.delete(key);
        }),
      deletePrefix: (prefix) =>
        Effect.flatMap(checkedPrefix(prefix), (prefix) =>
          Effect.sync(() => {
            for (const key of [...objects.keys()])
              if (key.startsWith(prefix)) objects.delete(key);
          }),
        ),
    });
  };
}
