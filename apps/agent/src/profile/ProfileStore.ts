// Хранилище зашифрованных профилей в S3-совместимом бакете (RustFS), поверх
// `Bun.S3Client` (path-style). Расшифровка/шифровка — `./codec`.
import { Context, Duration, Effect, Layer, Redacted, Schema } from "effect";
import { AgentConfig } from "../config";
import {
  importProfileKey,
  openProfile,
  type ProfileKeyInvalid,
  sealProfile,
} from "./codec";

/**
 * Ошибка хранилища: сбой сети/S3 (`operation` — `get`/`put`/`remove`) либо
 * повреждённый объект, обёрнутый из `ProfileCorrupt`. Тело объекта и ключ
 * шифрования в `message` никогда не попадают.
 */
export class ProfileStoreError extends Schema.TaggedError<ProfileStoreError>()(
  "ProfileStoreError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

export interface ProfileStoreShape {
  /** Расшифрованный tar профиля по ключу объекта. */
  readonly get: (
    objectKey: string,
  ) => Effect.Effect<Uint8Array, ProfileStoreError>;
  /**
   * Шифрует и загружает `tar`; ключ объекта —
   * `profiles/<userId>/<crypto.randomUUID()>.cgp`. `sizeBytes` — размер
   * зашифрованного (не исходного) объекта.
   */
  readonly put: (
    userId: string,
    tar: Uint8Array,
  ) => Effect.Effect<
    { readonly objectKey: string; readonly sizeBytes: number },
    ProfileStoreError
  >;
  readonly remove: (
    objectKey: string,
  ) => Effect.Effect<void, ProfileStoreError>;
}

export interface ProfileStoreOptions {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly profileKey: CryptoKey;
}

/**
 * Предельное время операций: RustFS, который принял соединение и молчит, не
 * должен вешать остановку/запуск сессии и установщик — по таймауту операция
 * падает `ProfileStoreError`, и срабатывают обычные пути отказа
 * (profile-unsaved / Failed).
 */
export const REMOVE_TIMEOUT = Duration.seconds(30);
/** Таймаут `client.file(key).stat()` в `get` — узнать размер перед загрузкой. */
export const STAT_TIMEOUT = Duration.seconds(30);

/**
 * Таймаут передачи (загрузки/выгрузки, вместе с (де)шифровкой) для архива
 * размером `bytes`: 2 минуты база + 1 с на каждые 2 МиБ (на 1 ГиБ — это ещё
 * 512 с), чтобы медленная RustFS не обрывала загрузку большого профиля раньше
 * времени, но и не вешала агента на маленьком дольше, чем нужно.
 */
export const transferTimeout = (bytes: number): Duration.Duration =>
  Duration.seconds(120 + Math.floor(bytes / (2 * 1024 * 1024)));

/** Ограничивает операцию `duration`; по истечении — `ProfileStoreError` «timeout». */
const withTimeout =
  (operation: string, duration: Duration.Duration) =>
  <A>(
    effect: Effect.Effect<A, ProfileStoreError>,
  ): Effect.Effect<A, ProfileStoreError> =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration,
        orElse: () =>
          Effect.fail(
            new ProfileStoreError({
              operation,
              message: `timeout after ${Duration.format(duration)}`,
            }),
          ),
      }),
    );

/** Оборачивает причину отказа промиса S3 в `ProfileStoreError`. */
const toStoreError =
  (operation: string) =>
  (cause: unknown): ProfileStoreError =>
    new ProfileStoreError({
      operation,
      message: cause instanceof Error ? cause.message : String(cause),
    });

/** Клиент хранилища профилей на `Bun.S3Client` с заданными параметрами доступа. */
export const make = (options: ProfileStoreOptions): ProfileStoreShape => {
  const client = new Bun.S3Client({
    endpoint: options.endpoint,
    bucket: options.bucket,
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    virtualHostedStyle: false,
  });

  return {
    get: (objectKey) =>
      Effect.gen(function* () {
        const stat = yield* Effect.tryPromise({
          try: () => client.file(objectKey).stat(),
          catch: toStoreError("get"),
        }).pipe(withTimeout("get", STAT_TIMEOUT));
        const buffer = yield* Effect.tryPromise({
          try: () => client.file(objectKey).arrayBuffer(),
          catch: toStoreError("get"),
        }).pipe(withTimeout("get", transferTimeout(stat.size)));
        return yield* openProfile(
          new Uint8Array(buffer),
          options.profileKey,
        ).pipe(
          Effect.mapError(
            (error) =>
              new ProfileStoreError({
                operation: "get",
                message: error.reason,
              }),
          ),
        );
      }),

    put: (userId, tar) =>
      Effect.gen(function* () {
        const sealed = yield* sealProfile(tar, options.profileKey);
        const objectKey = `profiles/${userId}/${crypto.randomUUID()}.cgp`;
        yield* Effect.tryPromise({
          try: () => client.write(objectKey, sealed),
          catch: toStoreError("put"),
        }).pipe(withTimeout("put", transferTimeout(sealed.byteLength)));
        return { objectKey, sizeBytes: sealed.length };
      }),

    remove: (objectKey) =>
      Effect.tryPromise({
        try: () => client.delete(objectKey),
        catch: toStoreError("remove"),
      }).pipe(Effect.asVoid, withTimeout("remove", REMOVE_TIMEOUT)),
  };
};

export class ProfileStore extends Context.Service<
  ProfileStore,
  ProfileStoreShape
>()("@cg/agent/ProfileStore") {
  static readonly make = make;
  /** Слой из `AgentConfig`: endpoint/bucket/ключи S3 и `PROFILE_KEY` (base64, 32 байта). */
  static readonly layer: Layer.Layer<
    ProfileStore,
    ProfileKeyInvalid,
    AgentConfig
  > = Layer.effect(
    ProfileStore,
    Effect.gen(function* () {
      const config = yield* AgentConfig;
      const profileKey = yield* importProfileKey(config.profileKey);
      return make({
        endpoint: config.s3Endpoint,
        bucket: config.s3Bucket,
        accessKeyId: Redacted.value(config.s3AccessKey),
        secretAccessKey: Redacted.value(config.s3SecretKey),
        profileKey,
      });
    }),
  );
}
