// S3 профилей и PROFILE_KEY хранит только оркестратор, агент получает их по
// `GET /agent/config`.
import { Duration, Effect, Redacted, Schema } from "effect";

/**
 * base64 ровно 32 байт (AES-256), как `openssl rand -base64 32`; та же
 * проверка, что у `PROFILE_KEY` оркестратора (`apps/orchestrator/src/config.ts`).
 */
const base64Key32Pattern = /^[A-Za-z0-9+/]{43}=$/;

/** Отдаёт `apps/orchestrator/src/http.ts`. */
const RemoteConfigResponse = Schema.Struct({
  s3: Schema.Struct({
    endpoint: Schema.String,
    bucket: Schema.String,
    accessKey: Schema.String,
    secretKey: Schema.String,
  }),
  profileKey: Schema.String,
});

export interface RemoteConfigValues {
  readonly s3Endpoint: string;
  readonly s3Bucket: string;
  readonly s3AccessKey: Redacted.Redacted<string>;
  readonly s3SecretKey: Redacted.Redacted<string>;
  readonly profileKey: Redacted.Redacted<string>;
}

/** Повторяется: оркестратор может быть недоступен, например во время своего деплоя. */
export class RemoteConfigUnreachable extends Schema.TaggedError<RemoteConfigUnreachable>()(
  "RemoteConfigUnreachable",
  { reason: Schema.String },
) {}

/** Повторяется: токен могут выдать заново повторным обменом кода подключения. */
export class RemoteConfigUnauthorized extends Schema.TaggedError<RemoteConfigUnauthorized>()(
  "RemoteConfigUnauthorized",
  {},
) {}

/** Не повторяется: тот же запрос даст тот же неверный ответ. */
export class RemoteConfigInvalid extends Schema.TaggedError<RemoteConfigInvalid>()(
  "RemoteConfigInvalid",
  { reason: Schema.String },
) {}

export type RemoteConfigError =
  RemoteConfigUnreachable | RemoteConfigUnauthorized | RemoteConfigInvalid;

/** Секреты ответа в ошибку не попадают — только текст причины сбоя сети или разбора. */
const attempt = (
  url: string,
  token: Redacted.Redacted<string>,
): Effect.Effect<RemoteConfigValues, RemoteConfigError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(url, {
          headers: { authorization: `Bearer ${Redacted.value(token)}` },
        }),
      catch: (error) =>
        new RemoteConfigUnreachable({
          reason: error instanceof Error ? error.message : String(error),
        }),
    });
    if (response.status === 401)
      return yield* Effect.fail(new RemoteConfigUnauthorized());
    if (!response.ok)
      return yield* Effect.fail(
        new RemoteConfigUnreachable({ reason: `HTTP ${response.status}` }),
      );
    const body = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: (error) =>
        new RemoteConfigUnreachable({
          reason: error instanceof Error ? error.message : String(error),
        }),
    });
    const decoded = yield* Schema.decodeUnknownEffect(RemoteConfigResponse)(
      body,
    ).pipe(
      Effect.mapError(
        (error) => new RemoteConfigInvalid({ reason: String(error) }),
      ),
    );
    if (!base64Key32Pattern.test(decoded.profileKey))
      return yield* Effect.fail(
        new RemoteConfigInvalid({
          reason: "profileKey: ожидается base64 ровно 32 байт",
        }),
      );
    return {
      s3Endpoint: decoded.s3.endpoint,
      s3Bucket: decoded.s3.bucket,
      s3AccessKey: Redacted.make(decoded.s3.accessKey),
      s3SecretKey: Redacted.make(decoded.s3.secretKey),
      profileKey: Redacted.make(decoded.profileKey),
    } satisfies RemoteConfigValues;
  });

/** Задержка повтора удваивается от `RETRY_MIN` до `RETRY_MAX`. */
export const RETRY_MIN = Duration.seconds(1);
export const RETRY_MAX = Duration.seconds(30);

/** Без предела попыток. Причина сбоя в логе не несёт тела ответа, поэтому секретов там нет. */
export const fetchRemoteConfig = (
  url: string,
  token: Redacted.Redacted<string>,
): Effect.Effect<RemoteConfigValues, RemoteConfigError> =>
  Effect.gen(function* () {
    let delay = RETRY_MIN;
    while (true) {
      const result = yield* Effect.result(attempt(url, token));
      if (result._tag === "Success") return result.success;
      const error = result.failure;
      if (error._tag === "RemoteConfigInvalid")
        return yield* Effect.fail(error);
      yield* error._tag === "RemoteConfigUnauthorized"
        ? Effect.logWarning("Worker token rejected by orchestrator")
        : Effect.logWarning("Waiting for orchestrator config", {
            reason: error.reason,
          });
      yield* Effect.sleep(delay);
      delay = Duration.min(Duration.times(delay, 2), RETRY_MAX);
    }
  });
