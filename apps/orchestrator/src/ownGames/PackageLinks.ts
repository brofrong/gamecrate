// Бакет пакетов «Из ящика» глазами оркестратора: ссылки на скачивание для агентов и уборка
// объектов удалённых версий. Ошибки S3 — дефекты.
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { OrchestratorConfig, type OwnGamesS3 } from "../config";

/** Ссылка живёт дольше скачивания самого большого пакета по медленному каналу. */
const LINK_TTL_SECONDS = 6 * 60 * 60;

export interface PackageLinksShape {
  /** `false` — ключей бакета нет, раскладка выключена. */
  readonly configured: boolean;
  /** Presigned GET на объект; ссылка — секрет до истечения, поэтому только `Redacted`. */
  readonly presign: (objectKey: string) => Redacted.Redacted<string>;
  readonly deleteObject: (objectKey: string) => Effect.Effect<void>;
  /** Все объекты под `prefix` (`images/<appId>/`). */
  readonly deleteKeys: (prefix: string) => Effect.Effect<void>;
}

/** Пустой или корневой префикс стёр бы весь бакет. */
const checkedPrefix = (prefix: string): Effect.Effect<string> =>
  prefix.length > 1 && prefix.endsWith("/")
    ? Effect.succeed(prefix)
    : Effect.die(new Error(`S3 deleteKeys: недопустимый префикс "${prefix}"`));

const s3Promise = <A>(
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

const clientFor = (config: OwnGamesS3, endpoint: string) =>
  new Bun.S3Client({
    endpoint,
    bucket: config.bucket,
    accessKeyId: Redacted.value(config.accessKey),
    secretAccessKey: Redacted.value(config.secretKey),
    region: "us-east-1",
    virtualHostedStyle: false,
  });

/**
 * Подпись S3 включает хост, поэтому ссылки подписываются публичным адресом (его видят
 * игровые серверы), а удаление идёт внутренним: публичный из сети главного может быть
 * недоступен.
 */
const make = (config: OwnGamesS3): PackageLinksShape => {
  const links = clientFor(config, config.publicEndpoint);
  const store = clientFor(config, config.endpoint);
  return {
    configured: true,
    presign: (objectKey) =>
      Redacted.make(
        links.presign(objectKey, {
          method: "GET",
          expiresIn: LINK_TTL_SECONDS,
        }),
      ),
    deleteObject: (objectKey) =>
      s3Promise("deleteObject", () => store.delete(objectKey)),
    deleteKeys: (prefix) =>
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
      ),
  };
};

const notConfiguredError = Effect.die(
  new Error(
    "бакет пакетов не настроен (OWN_GAMES_S3_ACCESS_KEY/OWN_GAMES_S3_SECRET_KEY)",
  ),
);

const notConfigured: PackageLinksShape = {
  configured: false,
  presign: () => {
    throw new Error(
      "бакет пакетов не настроен (OWN_GAMES_S3_ACCESS_KEY/OWN_GAMES_S3_SECRET_KEY)",
    );
  },
  deleteObject: () => notConfiguredError,
  deleteKeys: () => notConfiguredError,
};

/** Ссылка тестового слоя: по ней видно, что команда несёт ссылку именно на этот объект. */
export const testPackageUrl = (objectKey: string): string =>
  `https://s3.test/cg-own-games/${objectKey}?X-Amz-Signature=test-signature`;

/** Что тестовый слой удалил: `object <ключ>` и `prefix <префикс>` по порядку. */
export interface PackageLinksRecord {
  readonly deleted: Array<string>;
}

export class PackageLinks extends Context.Service<
  PackageLinks,
  PackageLinksShape
>()("@cg/orchestrator/PackageLinks") {
  static readonly layer: Layer.Layer<PackageLinks, never, OrchestratorConfig> =
    Layer.effect(
      PackageLinks,
      Effect.gen(function* () {
        const config = yield* OrchestratorConfig;
        if (Option.isSome(config.ownGamesS3))
          return make(config.ownGamesS3.value);
        yield* Effect.logWarning(
          "Own games placement disabled: OWN_GAMES_S3_ACCESS_KEY/OWN_GAMES_S3_SECRET_KEY are not set",
        );
        return notConfigured;
      }),
    );

  static readonly notConfigured: Layer.Layer<PackageLinks> = Layer.succeed(
    PackageLinks,
    notConfigured,
  );

  static readonly test = (
    record: PackageLinksRecord,
  ): Layer.Layer<PackageLinks> =>
    Layer.succeed(PackageLinks, {
      configured: true,
      presign: (objectKey) => Redacted.make(testPackageUrl(objectKey)),
      deleteObject: (objectKey) =>
        Effect.sync(() => {
          record.deleted.push(`object ${objectKey}`);
        }),
      deleteKeys: (prefix) =>
        Effect.flatMap(checkedPrefix(prefix), (prefix) =>
          Effect.sync(() => {
            record.deleted.push(`prefix ${prefix}`);
          }),
        ),
    });
}
