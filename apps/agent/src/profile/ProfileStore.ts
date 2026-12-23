// Зашифрованные профили в S3-совместимом бакете (RustFS), поверх `Bun.S3Client` (path-style).
import { join } from "node:path";
import { Context, Duration, Effect, Layer, Redacted, Schema } from "effect";
import { AgentConfig } from "../config";
import {
  importProfileKey,
  openProfile,
  type ProfileKeyInvalid,
  sealProfile,
} from "./codec";
import {
  makeProfileCache,
  PROFILE_CACHE_DIR,
  type ProfileCache,
} from "./profileCache";

/** Тело объекта и ключ шифрования в `message` никогда не попадают. */
export class ProfileStoreError extends Schema.TaggedError<ProfileStoreError>()(
  "ProfileStoreError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

export interface ProfileStoreShape {
  readonly get: (
    objectKey: string,
  ) => Effect.Effect<Uint8Array, ProfileStoreError>;
  /** `sizeBytes` — размер зашифрованного, а не исходного объекта. */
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
  /** Только копии на этом сервере: объекты в хранилище стирает оркестратор. */
  readonly forget: (userId: string) => Effect.Effect<void>;
}

export interface ProfileStoreOptions {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly profileKey: CryptoKey;
  readonly cache?: ProfileCache | undefined;
}

/**
 * RustFS, который принял соединение и молчит, не должен вешать сессию и
 * установщик: по таймауту срабатывают обычные пути отказа (profile-unsaved / Failed).
 */
export const REMOVE_TIMEOUT = Duration.seconds(30);
export const STAT_TIMEOUT = Duration.seconds(30);

/** 2 минуты + 1 с на 2 МиБ: медленная RustFS не обрывает большой профиль и не вешает агента на маленьком. */
export const transferTimeout = (bytes: number): Duration.Duration =>
  Duration.seconds(120 + Math.floor(bytes / (2 * 1024 * 1024)));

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

const toStoreError =
  (operation: string) =>
  (cause: unknown): ProfileStoreError =>
    new ProfileStoreError({
      operation,
      message: cause instanceof Error ? cause.message : String(cause),
    });

export const make = (options: ProfileStoreOptions): ProfileStoreShape => {
  const client = new Bun.S3Client({
    endpoint: options.endpoint,
    bucket: options.bucket,
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    virtualHostedStyle: false,
  });

  const open = (sealed: Uint8Array) =>
    openProfile(sealed, options.profileKey).pipe(
      Effect.mapError(
        (error) =>
          new ProfileStoreError({ operation: "get", message: error.reason }),
      ),
    );

  const download = (objectKey: string) =>
    Effect.gen(function* () {
      const stat = yield* Effect.tryPromise({
        try: () => client.file(objectKey).stat(),
        catch: toStoreError("get"),
      }).pipe(withTimeout("get", STAT_TIMEOUT));
      const buffer = yield* Effect.tryPromise({
        try: () => client.file(objectKey).arrayBuffer(),
        catch: toStoreError("get"),
      }).pipe(withTimeout("get", transferTimeout(stat.size)));
      return new Uint8Array(buffer);
    });

  const cached = (cache: ProfileCache, objectKey: string) =>
    Effect.gen(function* () {
      const sealed = yield* cache.read(objectKey);
      if (sealed === undefined) return undefined;
      return yield* open(sealed).pipe(
        Effect.catchTag("ProfileStoreError", (error) =>
          Effect.logWarning("Dropping a broken cached profile", {
            error: error.message,
          }).pipe(Effect.andThen(cache.drop(objectKey)), Effect.as(undefined)),
        ),
      );
    });

  const { cache } = options;
  return {
    get: (objectKey) =>
      Effect.gen(function* () {
        if (cache === undefined) return yield* open(yield* download(objectKey));
        const local = yield* cached(cache, objectKey);
        if (local !== undefined) return local;
        const sealed = yield* download(objectKey);
        const tar = yield* open(sealed);
        yield* cache.write(objectKey, sealed);
        return tar;
      }),

    put: (userId, tar) =>
      Effect.gen(function* () {
        const sealed = yield* sealProfile(tar, options.profileKey);
        const objectKey = `profiles/${userId}/${crypto.randomUUID()}.cgp`;
        yield* Effect.tryPromise({
          try: () => client.write(objectKey, sealed),
          catch: toStoreError("put"),
        }).pipe(withTimeout("put", transferTimeout(sealed.byteLength)));
        if (cache !== undefined) yield* cache.write(objectKey, sealed);
        return { objectKey, sizeBytes: sealed.length };
      }),

    remove: (objectKey) =>
      Effect.tryPromise({
        try: () => client.delete(objectKey),
        catch: toStoreError("remove"),
      }).pipe(
        Effect.asVoid,
        withTimeout("remove", REMOVE_TIMEOUT),
        Effect.ensuring(cache?.drop(objectKey) ?? Effect.void),
      ),

    forget: (userId) => cache?.forget(userId) ?? Effect.void,
  };
};

export class ProfileStore extends Context.Service<
  ProfileStore,
  ProfileStoreShape
>()("@cg/agent/ProfileStore") {
  static readonly make = make;
  /** `PROFILE_KEY` — base64 ровно 32 байт. */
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
        cache: makeProfileCache({
          dir: join(config.scratchDir, PROFILE_CACHE_DIR),
        }),
      });
    }),
  );
}
