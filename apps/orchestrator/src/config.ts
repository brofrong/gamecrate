// Конфигурация оркестратора из окружения (`.env`). Секреты — только Redacted.
import {
  Config,
  ConfigProvider,
  Context,
  Effect,
  Layer,
  Option,
  type Redacted,
  Schema,
} from "effect";
import type { SelectelCredentials } from "./cloud/Selectel";

/**
 * base64 ровно 32 байт (AES-256): 43 символа и один `=` — после декодирования
 * всегда 32 байта.
 */
const base64Key32Pattern = /^[A-Za-z0-9+/]{43}=$/;

/** Ключ AES-256 из переменной `name`: нет или не тот формат — ConfigError без значения. */
const base64Key32 = (name: string) =>
  Config.schema(
    Schema.Redacted(Schema.String.check(Schema.isPattern(base64Key32Pattern))),
    name,
  );

/** `RELAY_SECRET`: не короче 32 символов; нет или короче — ConfigError без значения. */
export const relaySecret = Config.schema(
  Schema.Redacted(Schema.String.check(Schema.isMinLength(32))),
  "RELAY_SECRET",
);

/**
 * Только origin: схема `http://` или `https://`, хост и необязательный порт,
 * допустим один хвостовой `/`; без пути, query, `#` и `user@`. Адрес
 * подставляется в скрипт установки (`…/agent/<файл>`) и в `wss://…/agent`, так
 * что путь в нём дал бы чужие адреса.
 */
const originPattern = /^https?:\/\/[^\s/?#@]+\/?$/;

/** Учётные данные реестра образов (только на чтение), которые получают агенты. */
export interface RegistryCredentials {
  readonly server: string;
  readonly username: string;
  readonly password: Redacted.Redacted<string>;
}

/**
 * Три переменные реестра, которые задаются все вместе (по образцу `pairOrNone`
 * в `apps/api/src/config.ts`): `None`, если не задана ни одна (пустая строка
 * `${VAR:-}` в docker compose и отсутствие переменной равнозначны), и
 * `ConfigError`, если задана только часть.
 */
const registryOrNone: Config.Config<Option.Option<RegistryCredentials>> =
  Config.all([
    Config.option(Config.String("REGISTRY_SERVER")),
    Config.option(Config.String("REGISTRY_USERNAME")),
    Config.option(Config.Redacted("REGISTRY_PASSWORD")),
  ]).pipe(
    Config.mapEffect(([server, username, password]) => {
      if (
        Option.isSome(server) &&
        Option.isSome(username) &&
        Option.isSome(password)
      )
        return Effect.succeed(
          Option.some({
            server: server.value,
            username: username.value,
            password: password.value,
          }),
        );
      if (
        Option.isNone(server) &&
        Option.isNone(username) &&
        Option.isNone(password)
      )
        return Effect.succeed(Option.none());
      return Effect.fail(
        new Config.ConfigError(
          new ConfigProvider.SourceError({
            message:
              "REGISTRY_SERVER/REGISTRY_USERNAME/REGISTRY_PASSWORD: переменные должны быть заданы вместе или не заданы вовсе",
          }),
        ),
      );
    }),
  );

/** Бакет пакетов игр «Из ящика»: оркестратор подписывает ссылки агентам и убирает объекты. */
export interface OwnGamesS3 {
  /** Адрес S3, как его видят игровые серверы: на него выписываются ссылки. */
  readonly publicEndpoint: string;
  /** Адрес S3 внутри сети главного: удаление объектов. */
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKey: Redacted.Redacted<string>;
  readonly secretKey: Redacted.Redacted<string>;
}

/**
 * Ключи бакета пакетов: оба или ни одного (по образцу `pairOrNone` в `apps/api/src/config.ts`).
 * Без ключей оркестратор стартует, а раскладка пакетов выключена.
 */
const ownGamesKeysOrNone = Config.all([
  Config.option(Config.Redacted("OWN_GAMES_S3_ACCESS_KEY")),
  Config.option(Config.Redacted("OWN_GAMES_S3_SECRET_KEY")),
]).pipe(
  Config.mapEffect(([accessKey, secretKey]) => {
    if (Option.isSome(accessKey) && Option.isSome(secretKey))
      return Effect.succeed(
        Option.some({ accessKey: accessKey.value, secretKey: secretKey.value }),
      );
    if (Option.isNone(accessKey) && Option.isNone(secretKey))
      return Effect.succeed(Option.none());
    return Effect.fail(
      new Config.ConfigError(
        new ConfigProvider.SourceError({
          message:
            "OWN_GAMES_S3_ACCESS_KEY/OWN_GAMES_S3_SECRET_KEY: переменные должны быть заданы вместе или не заданы вовсе",
        }),
      ),
    );
  }),
);

const withoutTrailingSlash = (url: string) => url.replace(/\/+$/, "");

/** `ConfigError` без значения с именами недостающих переменных Selectel (через запятую). */
const selectelConfigError = (
  missing: ReadonlyArray<string>,
): Config.ConfigError =>
  new Config.ConfigError(
    new ConfigProvider.SourceError({
      message: `Облако Selectel: не заданы ${missing.join(", ")}`,
    }),
  );

/**
 * Учётные данные Selectel (`SelectelCredentials`): сервисный пользователь по паролю
 * (`SELECTEL_ACCOUNT_ID`, `SELECTEL_PROJECT_ID`, `SELECTEL_USERNAME`, `SELECTEL_PASSWORD`) — для
 * прода, или готовый токен (`SELECTEL_TOKEN`, `SELECTEL_PROJECT_ID`) — только для отладки на
 * стенде (панельный токен живёт ~24 ч). Ни одной переменной не задано — `None`; режим определяет
 * характерная для него переменная (`SELECTEL_USERNAME`/`SELECTEL_PASSWORD`/`SELECTEL_ACCOUNT_ID` —
 * пароль, `SELECTEL_TOKEN` — токен; `SELECTEL_PROJECT_ID` общий для обоих); неполный набор
 * выбранного режима — `ConfigError` с именами недостающих переменных.
 */
const selectelOrNone: Config.Config<Option.Option<SelectelCredentials>> =
  Config.all([
    Config.option(Config.String("SELECTEL_ACCOUNT_ID")),
    Config.option(Config.String("SELECTEL_PROJECT_ID")),
    Config.option(Config.String("SELECTEL_USERNAME")),
    Config.option(Config.Redacted("SELECTEL_PASSWORD")),
    Config.option(Config.Redacted("SELECTEL_TOKEN")),
  ]).pipe(
    Config.mapEffect(([accountId, projectId, username, password, token]) => {
      if (
        Option.isNone(accountId) &&
        Option.isNone(projectId) &&
        Option.isNone(username) &&
        Option.isNone(password) &&
        Option.isNone(token)
      )
        return Effect.succeed(Option.none());

      const passwordModeVar =
        Option.isSome(accountId) ||
        Option.isSome(username) ||
        Option.isSome(password);
      const tokenMode = Option.isSome(token) && !passwordModeVar;

      if (tokenMode) {
        if (Option.isNone(projectId))
          return Effect.fail(selectelConfigError(["SELECTEL_PROJECT_ID"]));
        return Effect.succeed(
          Option.some({
            _tag: "Token" as const,
            token: token.value,
            projectId: projectId.value,
          }),
        );
      }

      if (
        Option.isSome(accountId) &&
        Option.isSome(projectId) &&
        Option.isSome(username) &&
        Option.isSome(password)
      )
        return Effect.succeed(
          Option.some({
            _tag: "Password" as const,
            accountId: accountId.value,
            projectId: projectId.value,
            username: username.value,
            password: password.value,
          }),
        );

      const missing = [
        ["SELECTEL_ACCOUNT_ID", Option.isSome(accountId)] as const,
        ["SELECTEL_PROJECT_ID", Option.isSome(projectId)] as const,
        ["SELECTEL_USERNAME", Option.isSome(username)] as const,
        ["SELECTEL_PASSWORD", Option.isSome(password)] as const,
      ]
        .filter(([, isSet]) => !isSet)
        .map(([name]) => name);
      return Effect.fail(selectelConfigError(missing));
    }),
  );

/** Описание переменных окружения оркестратора (без производных значений). */
const orchestratorEnv = Config.all({
  port: Config.Port("ORCHESTRATOR_PORT").pipe(Config.withDefault(3001)),
  databaseUrl: Config.Redacted("DATABASE_URL"),
  /**
   * Публичный адрес главного сервера (`https://game.example.ru`): отсюда
   * `orchestratorUrl` агента в ответе обмена кода (`wss://…/agent`, см.
   * `agentWebsocketUrl`). Только origin (`originPattern`), хвостовой `/`
   * отбрасывается; без схемы `http(s)://` или с путём — ConfigError при старте.
   */
  publicUrl: Config.schema(
    Schema.String.check(Schema.isPattern(originPattern)),
    "ORCHESTRATOR_PUBLIC_URL",
  ).pipe(Config.map((url) => url.replace(/\/$/, ""))),
  /** Внутренний порт тоннеля стрима для api (`/relay/<sessionId>/…`); наружу не публикуется. */
  relayPort: Config.Port("RELAY_PORT").pipe(Config.withDefault(3002)),
  /**
   * Общий секрет relay с api (`RELAY_SECRET`, не короче 32 символов,
   * `openssl rand -hex 32`): без него в заголовке `x-cg-relay-secret` relay
   * отвечает 403. Нужен, потому что оркестратор в сети `proxy` (маршрут
   * `/agent*`) и relay слушается и там.
   */
  relaySecret: relaySecret,
  /**
   * Хранилище профилей, как его видят игровые серверы (`/agent/config`):
   * публичный адрес S3 главного (`S3_PUBLIC_ENDPOINT`), бакет и ключи.
   */
  s3PublicEndpoint: Config.String("S3_PUBLIC_ENDPOINT"),
  /** То же хранилище изнутри сети главного: оттуда публичный адрес может быть недоступен. */
  s3Endpoint: Config.String("S3_ENDPOINT").pipe(
    Config.withDefault("http://cg-rustfs:9000"),
  ),
  s3Bucket: Config.String("S3_BUCKET").pipe(Config.withDefault("cg-profiles")),
  s3AccessKey: Config.Redacted("S3_ACCESS_KEY"),
  s3SecretKey: Config.Redacted("S3_SECRET_KEY"),
  /**
   * Ключ шифрования профилей (`PROFILE_KEY`), который агенты получают через
   * `/agent/config`: base64 ровно 32 байт, как `SEED_KEY`. Нет или не тот
   * формат — ConfigError при старте; значение в ошибку не попадает.
   */
  profileKey: base64Key32("PROFILE_KEY"),
  /** Версия релиза (тег образов): агент после обмена кода ставит эту же. */
  cgVersion: Config.String("CG_VERSION").pipe(Config.withDefault("dev")),
  /** Реестр образов для агентов: все три `REGISTRY_*` или ни одной (тогда `None`). */
  registry: registryOrNone,
  /**
   * Ключ шифрования посеянных входов Steam в БД (`steam_login_seeds`,
   * AES-256-GCM): base64 ровно 32 байт (`openssl rand -base64 32`). Нет или не
   * тот формат — ConfigError при старте; значение в ошибку не попадает.
   */
  seedKey: base64Key32("SEED_KEY"),
  /** Сырое `CLOUD_INSTALL_TAG`; итоговое значение — `cloudInstallTag` ниже. */
  cloudInstallTagEnv: Config.option(Config.String("CLOUD_INSTALL_TAG")),
  /** Учётные данные Selectel (пароль/токен) или `None`, если облако не настроено. */
  selectel: selectelOrNone,
  /**
   * Бинарник плагина `docker compose`, который оркестратор отдаёт по `GET /agent/docker-compose`
   * (кладёт в образ deploy/Dockerfile). Облачный сервер ставит плагин отсюда: репозитории Docker и
   * NVIDIA из Selectel недоступны, а install.sh без плагина не работает.
   */
  dockerComposeBin: Config.String("DOCKER_COMPOSE_BIN").pipe(
    Config.withDefault("/opt/cg-bin/docker-compose"),
  ),
  /** Сырое `OWN_GAMES_S3_PUBLIC_ENDPOINT`; не задано — `S3_PUBLIC_ENDPOINT` (`ownGamesS3` ниже). */
  ownGamesPublicEndpointEnv: Config.option(
    Config.String("OWN_GAMES_S3_PUBLIC_ENDPOINT"),
  ),
  ownGamesEndpoint: Config.String("OWN_GAMES_S3_ENDPOINT").pipe(
    Config.withDefault("http://cg-rustfs:9000"),
  ),
  ownGamesBucket: Config.String("OWN_GAMES_S3_BUCKET").pipe(
    Config.withDefault("cg-own-games"),
  ),
  ownGamesKeys: ownGamesKeysOrNone,
  /** Регион Selectel (пулы GPU `ru-6a`/`ru-7b`). */
  selectelRegion: Config.String("SELECTEL_REGION").pipe(
    Config.withDefault("ru-6"),
  ),
});

/**
 * `cloudInstallTag` — метка установки облака (`cg-managed=<метка>` в метаданных серверов и
 * дисков, в тегах IP и сети), по умолчанию хост публичного адреса. Прод и стенд в одном проекте
 * Selectel должны иметь разные метки, иначе сверка одного трогает серверы другого.
 */
export const orchestratorConfig = orchestratorEnv.pipe(
  Config.map(
    ({
      cloudInstallTagEnv,
      ownGamesPublicEndpointEnv,
      ownGamesEndpoint,
      ownGamesBucket,
      ownGamesKeys,
      ...values
    }) => ({
      ...values,
      cloudInstallTag: Option.getOrElse(
        Option.filter(cloudInstallTagEnv, (tag) => tag.trim() !== ""),
        () => new URL(values.publicUrl).host,
      ),
      ownGamesS3: Option.map(ownGamesKeys, (keys): OwnGamesS3 => ({
        publicEndpoint: withoutTrailingSlash(
          Option.getOrElse(
            Option.filter(
              ownGamesPublicEndpointEnv,
              (url) => url.trim() !== "",
            ),
            () => values.s3PublicEndpoint,
          ),
        ),
        endpoint: withoutTrailingSlash(ownGamesEndpoint),
        bucket: ownGamesBucket,
        ...keys,
      })),
    }),
  ),
);

export type OrchestratorConfigValues = Config.Success<
  typeof orchestratorConfig
>;

/**
 * Адрес WebSocket агентов по публичному адресу главного: схема `http` →
 * `ws`, `https` → `wss`, плюс `/agent` (`https://g.example` →
 * `wss://g.example/agent`); хвостовые `/` публичного адреса отбрасываются.
 */
export const agentWebsocketUrl = (publicUrl: string): string =>
  `${publicUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/agent`;

export class OrchestratorConfig extends Context.Service<
  OrchestratorConfig,
  OrchestratorConfigValues
>()("@cg/orchestrator/OrchestratorConfig") {
  static readonly layer: Layer.Layer<OrchestratorConfig, Config.ConfigError> =
    Layer.effect(OrchestratorConfig, orchestratorConfig);
}
