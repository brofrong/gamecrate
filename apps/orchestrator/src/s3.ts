// Общее для бакетов оркестратора: клиент и удаление по префиксу. Ошибки S3 — дефекты.
import { Effect, Redacted } from "effect";

export interface S3Access {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKey: Redacted.Redacted<string>;
  readonly secretKey: Redacted.Redacted<string>;
}

export const s3Client = (access: S3Access) =>
  new Bun.S3Client({
    endpoint: access.endpoint,
    bucket: access.bucket,
    accessKeyId: Redacted.value(access.accessKey),
    secretAccessKey: Redacted.value(access.secretKey),
    region: "us-east-1",
    virtualHostedStyle: false,
  });

/** Пустой или корневой префикс стёр бы весь бакет. */
export const checkedPrefix = (prefix: string): Effect.Effect<string> =>
  prefix.length > 1 && prefix.endsWith("/")
    ? Effect.succeed(prefix)
    : Effect.die(new Error(`S3 deleteKeys: недопустимый префикс "${prefix}"`));

export const s3Promise = <A>(
  operation: string,
  run: () => Promise<A>,
): Effect.Effect<A> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new Error(
        `S3 ${operation}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      ),
  }).pipe(Effect.orDie);

/** Удаляет все объекты под `prefix`. */
export const deleteKeys = (
  store: Bun.S3Client,
  prefix: string,
): Effect.Effect<void> =>
  Effect.flatMap(checkedPrefix(prefix), (prefix) =>
    s3Promise("deleteKeys", async () => {
      // сначала весь список, потом удаление: удаление между страницами может сдвинуть продолжение
      const keys: string[] = [];
      let continuationToken: string | undefined;
      do {
        const page = await store.list(
          continuationToken === undefined
            ? { prefix }
            : { prefix, continuationToken },
        );
        for (const object of page.contents ?? []) keys.push(object.key);
        continuationToken = page.isTruncated
          ? page.nextContinuationToken
          : undefined;
      } while (continuationToken !== undefined);
      for (const key of keys) await store.delete(key);
    }),
  );
