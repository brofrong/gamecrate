// Клиент Selectel: OpenStack API (Keystone/Nova/Neutron/Cinder) региона `ru-6`. Пути и тела
// запросов — как в рабочем `deploy/selectel/measure-instance-start.sh`, кроме
// `delete_on_termination: false` в `createServer` (диском при удалении управляем сами).
// Группа безопасности в теле сервера крепится по id через
// `security_groups:[{name: securityGroupId}]` — Nova у Neutron-сетей ищет группу по полю `name`
// и среди имени, и среди id, так что отдельный Neutron-порт не нужен (предварительно созданный
// порт Nova не удаляет при удалении сервера — `preserve_on_delete` — и он не несёт метки
// `cg-managed`, так что протёк бы мимо очистки по тегу).
import type { CloudInfra } from "@cg/rpc";
import {
  Cause,
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

/** Базовый URL региональных API (Nova/Neutron/Cinder) — без схемы идентификации. */
const apiUrl = (region: string, path: string): string =>
  `https://${region}.cloud.api.selcloud.ru/${path}`;

/** Keystone живёт отдельно от региона. */
const identityUrl = (path: string): string =>
  `https://cloud.api.selcloud.ru/identity/v3/${path}`;

/** Метка ресурсов облака, принадлежащих установке (Neutron tags, `metadata` для томов/серверов). */
const managedTag = (installTag: string): string => `cg-managed=${installTag}`;

export class SelectelError extends Schema.TaggedError<SelectelError>()(
  "SelectelError",
  {
    kind: Schema.Literals([
      "auth",
      "quota",
      "capacity",
      "notConfigured",
      "api",
    ]),
    message: Schema.String,
    status: Schema.NullOr(Schema.Int),
  },
) {}

const apiError = (status: number | null, message: string): SelectelError =>
  new SelectelError({ kind: "api", message, status });

/**
 * Признак отказа Nova «No valid host was found»: в зоне нет свободных хостов нужной
 * конфигурации. Тот же текст приходит и в ответе на заказ, и в `fault` сервера в `ERROR`.
 */
export const NO_VALID_HOST = "no valid host";

export const isNoValidHost = (text: string): boolean =>
  text.toLowerCase().includes(NO_VALID_HOST);

/** 401 → `auth`; 403 с «quota» в тексте / 413 → `quota`; «No valid host» → `capacity`. */
const classify = (status: number, text: string): SelectelError => {
  const lower = text.toLowerCase();
  if (isNoValidHost(text))
    return new SelectelError({ kind: "capacity", message: text, status });
  if (status === 401)
    return new SelectelError({
      kind: "auth",
      message: text === "" ? "Selectel: не авторизован" : text,
      status,
    });
  if (status === 413 || (status === 403 && lower.includes("quota")))
    return new SelectelError({ kind: "quota", message: text, status });
  return new SelectelError({
    kind: "api",
    message: text === "" ? `Selectel: HTTP ${status}` : text,
    status,
  });
};

const parseJsonSafe = (text: string): unknown => {
  const trimmed = text.trim();
  if (trimmed === "") return {};
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return {};
  }
};

export type SelectelCredentials =
  | {
      readonly _tag: "Password";
      readonly accountId: string;
      readonly projectId: string;
      readonly username: string;
      readonly password: Redacted.Redacted<string>;
    }
  | {
      readonly _tag: "Token";
      readonly token: Redacted.Redacted<string>;
      readonly projectId: string;
    };

export interface ServerInfo {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly volumeIds: ReadonlyArray<string>;
  readonly fault: string | null;
}

export interface CreateServerRequest {
  readonly name: string;
  readonly flavorId: string;
  readonly imageId: string;
  readonly volumeGb: number;
  readonly volumeType: string;
  readonly zone: string;
  readonly networkId: string;
  readonly securityGroupId: string;
  readonly userData: string;
  readonly metadata: Readonly<Record<string, string>>;
}

interface SelectelShape {
  /**
   * Учётные данные заданы (`SELECTEL_*` в `.env`). Без них любой вызов падает
   * `notConfigured`; флаг даёт проверить это заранее, без вызова (сверка, решение
   * планировщика «ждать облачный сервер»).
   */
  readonly configured: boolean;
  readonly createFloatingIp: (
    externalNetworkId: string,
    tag: string,
  ) => Effect.Effect<{ id: string; address: string }, SelectelError>;
  readonly associateFloatingIp: (
    fipId: string,
    serverId: string,
  ) => Effect.Effect<void, SelectelError>;
  readonly createServer: (
    req: CreateServerRequest,
  ) => Effect.Effect<{ id: string }, SelectelError>;
  readonly getServer: (
    id: string,
  ) => Effect.Effect<Option.Option<ServerInfo>, SelectelError>;
  readonly listServers: () => Effect.Effect<
    ReadonlyArray<ServerInfo>,
    SelectelError
  >;
  readonly deleteServer: (id: string) => Effect.Effect<void, SelectelError>;
  readonly tagVolume: (
    id: string,
    metadata: Readonly<Record<string, string>>,
  ) => Effect.Effect<void, SelectelError>;
  readonly listVolumes: () => Effect.Effect<
    ReadonlyArray<{
      id: string;
      status: string;
      metadata: Readonly<Record<string, string>>;
    }>,
    SelectelError
  >;
  readonly deleteVolume: (id: string) => Effect.Effect<void, SelectelError>;
  readonly listFloatingIps: (
    tag: string,
  ) => Effect.Effect<
    ReadonlyArray<{ id: string; address: string; portId: string | null }>,
    SelectelError
  >;
  readonly deleteFloatingIp: (id: string) => Effect.Effect<void, SelectelError>;
  readonly floatingIpQuota: () => Effect.Effect<number, SelectelError>;
  readonly ensureInfra: (
    tag: string,
  ) => Effect.Effect<CloudInfra, SelectelError>;
  readonly tokenExpiresAt: () => Effect.Effect<Date | null, SelectelError>;
  /**
   * Консоль сервера (`os-getConsoleOutput`, Nova) — то же, что видно в веб-консоли
   * Selectel; при загрузке туда попадает Grub/ядро/cloud-init и, с нашим `userData`,
   * вывод `install.sh` со штампами времени (`stampLines`). Сервер уже удалён (404) —
   * пустая строка, не ошибка: читать консоль перед окончательным удалением можно и
   * после того, как Nova начала его удалять.
   */
  readonly consoleOutput: (
    osServerId: string,
  ) => Effect.Effect<string, SelectelError>;
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

const buildRequest = (
  method: Method,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): HttpClientRequest.HttpClientRequest => {
  const base = HttpClientRequest.make(method)(url, { headers });
  return body === undefined
    ? base
    : HttpClientRequest.bodyJsonUnsafe(base, body);
};

interface RawResponse {
  readonly status: number;
  readonly text: string;
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * Зависшее соединение не должно навсегда держать фибер цикла облака: по пределу запрос — сбой
 * API, следующий тик попробует снова.
 */
const REQUEST_TIMEOUT_SECONDS = 45;

/**
 * Один сетевой вызов; любая ошибка клиента (транспорт, тело) и нет ответа за
 * `REQUEST_TIMEOUT_SECONDS` → `SelectelError` kind `api`.
 */
const sendOnce = (
  client: HttpClient.HttpClient,
  method: Method,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Effect.Effect<RawResponse, SelectelError> =>
  client.execute(buildRequest(method, url, headers, body)).pipe(
    Effect.flatMap((response) =>
      response.text.pipe(
        Effect.map((text) => ({
          status: response.status,
          text,
          headers: response.headers,
        })),
      ),
    ),
    Effect.timeout(`${REQUEST_TIMEOUT_SECONDS} seconds`),
    Effect.catch((error) =>
      Effect.fail(
        Cause.isTimeoutError(error)
          ? apiError(
              null,
              `Selectel: нет ответа за ${REQUEST_TIMEOUT_SECONDS} с (${method} ${url})`,
            )
          : apiError(null, `Selectel: сеть (${method} ${url})`),
      ),
    ),
  );

interface TokenState {
  readonly token: string;
  readonly expiresAt: Date;
}

const TOKEN_EXPIRY_MARGIN_MS = 5 * 60 * 1000;

const parseTokenBody = (text: string): { expiresAt: Date } | undefined => {
  const body = parseJsonSafe(text) as { token?: { expires_at?: string } };
  const expiresAtRaw = body.token?.expires_at;
  return expiresAtRaw === undefined
    ? undefined
    : { expiresAt: new Date(expiresAtRaw) };
};

/** Keystone: `POST auth/tokens` (домен — accountId, scope — проект), токен — `X-Subject-Token`. */
const passwordAuth = (
  client: HttpClient.HttpClient,
  credentials: Extract<SelectelCredentials, { _tag: "Password" }>,
): Effect.Effect<TokenState, SelectelError> => {
  const authBody = {
    auth: {
      identity: {
        methods: ["password"],
        password: {
          user: {
            name: credentials.username,
            domain: { name: credentials.accountId },
            password: Redacted.value(credentials.password),
          },
        },
      },
      scope: { project: { id: credentials.projectId } },
    },
  };
  return sendOnce(
    client,
    "POST",
    identityUrl("auth/tokens"),
    {},
    authBody,
  ).pipe(
    Effect.flatMap((response) => {
      if (response.status >= 400)
        return Effect.fail(classify(response.status, response.text));
      const subjectToken = response.headers["x-subject-token"];
      const parsed = parseTokenBody(response.text);
      if (subjectToken === undefined || parsed === undefined)
        return Effect.fail(
          apiError(response.status, "Selectel: Keystone не вернул токен"),
        );
      return Effect.succeed({
        token: subjectToken,
        expiresAt: parsed.expiresAt,
      });
    }),
  );
};

/** Режим `Token`: токен как есть, срок жизни узнаём через `GET auth/tokens`. */
const probeToken = (
  client: HttpClient.HttpClient,
  token: string,
): Effect.Effect<TokenState, SelectelError> =>
  sendOnce(
    client,
    "GET",
    identityUrl("auth/tokens"),
    { "X-Auth-Token": token, "X-Subject-Token": token },
    undefined,
  ).pipe(
    Effect.flatMap((response) => {
      if (response.status >= 400)
        return Effect.fail(classify(response.status, response.text));
      const parsed = parseTokenBody(response.text);
      if (parsed === undefined)
        return Effect.fail(
          apiError(response.status, "Selectel: Keystone не вернул срок токена"),
        );
      return Effect.succeed({ token, expiresAt: parsed.expiresAt });
    }),
  );

interface Authenticator {
  readonly validToken: () => Effect.Effect<string, SelectelError>;
  readonly invalidate: () => void;
  readonly expiresAt: () => Date | null;
}

/**
 * Пауза перед новой попыткой входа после отказа Keystone (`auth`): неверный пароль или
 * отозванный токен не исправятся сами, а цикл облака
 * ходит в Selectel каждые 5 с — без паузы это был бы вход каждые 5 с. Пауза растёт
 * 1 → 2 → 4 → 8 → 10 мин (потолок); удачный вход её сбрасывает. Пока пауза идёт,
 * запрос сразу падает прежней ошибкой, без обращения к Keystone.
 */
const AUTH_BACKOFF_FIRST_MS = 60 * 1000;
const AUTH_BACKOFF_MAX_MS = 10 * 60 * 1000;

interface AuthFailure {
  readonly error: SelectelError;
  readonly until: number;
  readonly delayMs: number;
}

const makeAuthenticator = (
  client: HttpClient.HttpClient,
  credentials: SelectelCredentials,
): Authenticator => {
  let cached: TokenState | null = null;
  let failure: AuthFailure | null = null;

  const authenticate = (): Effect.Effect<TokenState, SelectelError> =>
    credentials._tag === "Token"
      ? probeToken(client, Redacted.value(credentials.token))
      : passwordAuth(client, credentials);

  const validToken = (): Effect.Effect<string, SelectelError> =>
    Effect.gen(function* () {
      if (
        cached !== null &&
        Date.now() < cached.expiresAt.getTime() - TOKEN_EXPIRY_MARGIN_MS
      ) {
        return cached.token;
      }
      const now = yield* Clock.currentTimeMillis;
      if (failure !== null && now < failure.until)
        return yield* Effect.fail(failure.error);
      const fresh = yield* authenticate().pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error.kind !== "auth") return;
            const delayMs =
              failure === null
                ? AUTH_BACKOFF_FIRST_MS
                : Math.min(failure.delayMs * 2, AUTH_BACKOFF_MAX_MS);
            failure = { error, until: now + delayMs, delayMs };
          }),
        ),
      );
      failure = null;
      cached = fresh;
      return fresh.token;
    });

  return {
    validToken,
    invalidate: () => {
      cached = null;
    },
    expiresAt: () => cached?.expiresAt ?? null,
  };
};

/** Запрос с токеном; один повтор после 401 (сброс кэша токена, повторная авторизация). */
const execAuthed = (
  client: HttpClient.HttpClient,
  auth: Authenticator,
  method: Method,
  url: string,
  body: unknown,
): Effect.Effect<RawResponse, SelectelError> => {
  const headersFor = (token: string): Record<string, string> => ({
    "X-Auth-Token": token,
    "X-OpenStack-Nova-API-Version": "2.67",
  });
  return Effect.gen(function* () {
    const token = yield* auth.validToken();
    const first = yield* sendOnce(client, method, url, headersFor(token), body);
    if (first.status !== 401) return first;
    auth.invalidate();
    const fresh = yield* auth.validToken();
    return yield* sendOnce(client, method, url, headersFor(fresh), body);
  });
};

const notConfiguredError = (): SelectelError =>
  new SelectelError({
    kind: "notConfigured",
    message: "Selectel: нет учётных данных",
    status: null,
  });

const notConfiguredShape: SelectelShape = {
  configured: false,
  createFloatingIp: () => Effect.fail(notConfiguredError()),
  associateFloatingIp: () => Effect.fail(notConfiguredError()),
  createServer: () => Effect.fail(notConfiguredError()),
  getServer: () => Effect.fail(notConfiguredError()),
  listServers: () => Effect.fail(notConfiguredError()),
  deleteServer: () => Effect.fail(notConfiguredError()),
  tagVolume: () => Effect.fail(notConfiguredError()),
  listVolumes: () => Effect.fail(notConfiguredError()),
  deleteVolume: () => Effect.fail(notConfiguredError()),
  listFloatingIps: () => Effect.fail(notConfiguredError()),
  deleteFloatingIp: () => Effect.fail(notConfiguredError()),
  floatingIpQuota: () => Effect.fail(notConfiguredError()),
  ensureInfra: () => Effect.fail(notConfiguredError()),
  tokenExpiresAt: () => Effect.fail(notConfiguredError()),
  consoleOutput: () => Effect.fail(notConfiguredError()),
};

const toBase64 = (text: string): string =>
  Buffer.from(text, "utf8").toString("base64");

/** Правила входа группы безопасности серверов облака: UDP-порты Selkies и ICMP. */
const securityGroupRules: ReadonlyArray<Record<string, unknown>> = [
  { protocol: "udp", port_range_min: 59000, port_range_max: 59099 },
  { protocol: "icmp" },
];

const makeConfigured = (
  client: HttpClient.HttpClient,
  credentials: SelectelCredentials,
  region: string,
): SelectelShape => {
  const auth = makeAuthenticator(client, credentials);
  const projectId = credentials.projectId;

  const req = <T>(
    method: Method,
    path: string,
    body?: unknown,
  ): Effect.Effect<T, SelectelError> =>
    execAuthed(client, auth, method, apiUrl(region, path), body).pipe(
      Effect.flatMap((response) =>
        response.status >= 400
          ? Effect.fail(classify(response.status, response.text))
          : Effect.succeed(parseJsonSafe(response.text) as T),
      ),
    );

  /** Удаление: 404 — успех (удаление идемпотентно), другие ошибки — наружу. */
  const reqAllowMissing = (
    method: Method,
    path: string,
  ): Effect.Effect<void, SelectelError> =>
    req(method, path).pipe(
      Effect.asVoid,
      Effect.catch((error) =>
        error.status === 404 ? Effect.void : Effect.fail(error),
      ),
    );

  const reqOption = <T>(
    method: Method,
    path: string,
  ): Effect.Effect<Option.Option<T>, SelectelError> =>
    req<T>(method, path).pipe(
      Effect.map(Option.some),
      Effect.catch((error) =>
        error.status === 404
          ? Effect.succeed(Option.none<T>())
          : Effect.fail(error),
      ),
    );

  const putTag = (
    resourcePath: string,
    tag: string,
  ): Effect.Effect<void, SelectelError> =>
    req("PUT", `${resourcePath}/tags/${encodeURIComponent(tag)}`).pipe(
      Effect.asVoid,
    );

  /**
   * Создание платного объекта и его последующая обработка (тег, доп. шаги) — два отдельных
   * вызова; если `continuation` падает (например, `PUT .../tags/...`), только что созданный
   * объект остаётся без метки `cg-managed` и невидим для очистки по тегу, хотя продолжает
   * тарифицироваться. Поэтому при ошибке `continuation` лучшим усилием удаляем объект
   * (`resourcePath`), ошибку самого удаления игнорируем, и возвращаем исходную ошибку.
   */
  const withCleanupOnFailure = <T>(
    resourcePath: string,
    continuation: Effect.Effect<T, SelectelError>,
  ): Effect.Effect<T, SelectelError> =>
    continuation.pipe(
      Effect.catch((error) =>
        req("DELETE", resourcePath).pipe(
          Effect.catch(() => Effect.void),
          Effect.flatMap(() => Effect.fail(error)),
        ),
      ),
    );

  /**
   * Та же схема для роутера: если после `add_router_interface` падает `continuation` (тег),
   * роутер уже держит интерфейс подсети — Neutron обычно отказывает удалять такой роутер, пока
   * интерфейс не отсоединён. Поэтому перед удалением лучшим усилием отсоединяем подсеть.
   */
  const withRouterCleanupOnFailure = <T>(
    routerId: string,
    subnetId: string,
    continuation: Effect.Effect<T, SelectelError>,
  ): Effect.Effect<T, SelectelError> =>
    continuation.pipe(
      Effect.catch((error) =>
        req("PUT", `network/v2.0/routers/${routerId}/remove_router_interface`, {
          subnet_id: subnetId,
        }).pipe(
          Effect.catch(() => Effect.void),
          Effect.flatMap(() =>
            req("DELETE", `network/v2.0/routers/${routerId}`),
          ),
          Effect.catch(() => Effect.void),
          Effect.flatMap(() => Effect.fail(error)),
        ),
      ),
    );

  const createFloatingIp = (
    externalNetworkId: string,
    tag: string,
  ): Effect.Effect<{ id: string; address: string }, SelectelError> =>
    req<{ floatingip: { id: string; floating_ip_address: string } }>(
      "POST",
      "network/v2.0/floatingips",
      { floatingip: { floating_network_id: externalNetworkId } },
    ).pipe(
      Effect.flatMap(({ floatingip }) =>
        withCleanupOnFailure(
          `network/v2.0/floatingips/${floatingip.id}`,
          putTag(
            `network/v2.0/floatingips/${floatingip.id}`,
            managedTag(tag),
          ).pipe(
            Effect.as({
              id: floatingip.id,
              address: floatingip.floating_ip_address,
            }),
          ),
        ),
      ),
    );

  const associateFloatingIp = (
    fipId: string,
    serverId: string,
  ): Effect.Effect<void, SelectelError> =>
    req<{ ports: ReadonlyArray<{ id: string }> }>(
      "GET",
      `network/v2.0/ports?device_id=${encodeURIComponent(serverId)}`,
    ).pipe(
      Effect.flatMap(({ ports }) => {
        const port = ports[0];
        if (port === undefined)
          return Effect.fail(
            apiError(null, `Selectel: у сервера ${serverId} нет порта`),
          );
        return req("PUT", `network/v2.0/floatingips/${fipId}`, {
          floatingip: { port_id: port.id },
        });
      }),
      Effect.asVoid,
    );

  const createServer = (
    serverReq: CreateServerRequest,
  ): Effect.Effect<{ id: string }, SelectelError> =>
    req<{ server: { id: string } }>("POST", "compute/v2.1/servers", {
      server: {
        name: serverReq.name,
        flavorRef: serverReq.flavorId,
        availability_zone: serverReq.zone,
        user_data: toBase64(serverReq.userData),
        metadata: serverReq.metadata,
        networks: [{ uuid: serverReq.networkId }],
        security_groups: [{ name: serverReq.securityGroupId }],
        block_device_mapping_v2: [
          {
            boot_index: 0,
            uuid: serverReq.imageId,
            source_type: "image",
            destination_type: "volume",
            volume_size: serverReq.volumeGb,
            volume_type: serverReq.volumeType,
            delete_on_termination: false,
          },
        ],
      },
    }).pipe(Effect.map(({ server }) => ({ id: server.id })));

  interface NovaServerJson {
    readonly id: string;
    readonly name: string;
    readonly status: string;
    readonly metadata?: Record<string, string>;
    readonly fault?: { readonly message?: string } | null;
    readonly "os-extended-volumes:volumes_attached"?: ReadonlyArray<{
      readonly id: string;
    }>;
  }

  const toServerInfo = (server: NovaServerJson): ServerInfo => ({
    id: server.id,
    name: server.name,
    status: server.status,
    metadata: server.metadata ?? {},
    volumeIds: (server["os-extended-volumes:volumes_attached"] ?? []).map(
      (volume) => volume.id,
    ),
    fault: server.fault?.message ?? null,
  });

  const getServer = (
    id: string,
  ): Effect.Effect<Option.Option<ServerInfo>, SelectelError> =>
    reqOption<{ server: NovaServerJson }>(
      "GET",
      `compute/v2.1/servers/${id}`,
    ).pipe(Effect.map(Option.map(({ server }) => toServerInfo(server))));

  const listServers = (): Effect.Effect<
    ReadonlyArray<ServerInfo>,
    SelectelError
  > =>
    req<{ servers: ReadonlyArray<NovaServerJson> }>(
      "GET",
      "compute/v2.1/servers/detail",
    ).pipe(Effect.map(({ servers }) => servers.map(toServerInfo)));

  const deleteServer = (id: string): Effect.Effect<void, SelectelError> =>
    reqAllowMissing("DELETE", `compute/v2.1/servers/${id}`);

  const tagVolume = (
    id: string,
    metadata: Readonly<Record<string, string>>,
  ): Effect.Effect<void, SelectelError> =>
    req("PUT", `volume/v3/volumes/${id}/metadata`, { metadata }).pipe(
      Effect.asVoid,
    );

  const listVolumes = (): Effect.Effect<
    ReadonlyArray<{
      id: string;
      status: string;
      metadata: Readonly<Record<string, string>>;
    }>,
    SelectelError
  > =>
    req<{
      volumes: ReadonlyArray<{
        id: string;
        status: string;
        metadata?: Record<string, string>;
      }>;
    }>("GET", "volume/v3/volumes/detail").pipe(
      Effect.map(({ volumes }) =>
        volumes.map((volume) => ({
          id: volume.id,
          status: volume.status,
          metadata: volume.metadata ?? {},
        })),
      ),
    );

  const deleteVolume = (id: string): Effect.Effect<void, SelectelError> =>
    reqAllowMissing("DELETE", `volume/v3/volumes/${id}`);

  const listFloatingIps = (
    tag: string,
  ): Effect.Effect<
    ReadonlyArray<{ id: string; address: string; portId: string | null }>,
    SelectelError
  > =>
    req<{
      floatingips: ReadonlyArray<{
        id: string;
        floating_ip_address: string;
        port_id: string | null;
      }>;
    }>(
      "GET",
      `network/v2.0/floatingips?tags=${encodeURIComponent(managedTag(tag))}`,
    ).pipe(
      Effect.map(({ floatingips }) =>
        floatingips.map((entry) => ({
          id: entry.id,
          address: entry.floating_ip_address,
          portId: entry.port_id ?? null,
        })),
      ),
    );

  const deleteFloatingIp = (id: string): Effect.Effect<void, SelectelError> =>
    reqAllowMissing("DELETE", `network/v2.0/floatingips/${id}`);

  const floatingIpQuota = (): Effect.Effect<number, SelectelError> =>
    req<{ quota: { floatingip: number } }>(
      "GET",
      `network/v2.0/quotas/${projectId}`,
    ).pipe(Effect.map(({ quota }) => quota.floatingip));

  const tokenExpiresAt = (): Effect.Effect<Date | null, SelectelError> =>
    Effect.sync(() => auth.expiresAt());

  const consoleOutput = (id: string): Effect.Effect<string, SelectelError> =>
    req<{ output: string }>("POST", `compute/v2.1/servers/${id}/action`, {
      "os-getConsoleOutput": {},
    }).pipe(
      Effect.map((body) => body.output),
      Effect.catch((error) =>
        error.status === 404 ? Effect.succeed("") : Effect.fail(error),
      ),
    );

  const findExternalNetwork = (): Effect.Effect<string, SelectelError> =>
    req<{ networks: ReadonlyArray<{ id: string }> }>(
      "GET",
      `network/v2.0/networks?${encodeURIComponent("router:external")}=true`,
    ).pipe(
      Effect.flatMap(({ networks }) => {
        const network = networks[0];
        return network === undefined
          ? Effect.fail(
              apiError(
                null,
                "Selectel: внешняя сеть (router:external=true) не найдена",
              ),
            )
          : Effect.succeed(network.id);
      }),
    );

  const ensureNetwork = (tag: string): Effect.Effect<string, SelectelError> =>
    req<{ networks: ReadonlyArray<{ id: string }> }>(
      "GET",
      `network/v2.0/networks?tags=${encodeURIComponent(managedTag(tag))}`,
    ).pipe(
      Effect.flatMap(({ networks }) => {
        const existing = networks[0];
        if (existing !== undefined) return Effect.succeed(existing.id);
        return req<{ network: { id: string } }>(
          "POST",
          "network/v2.0/networks",
          {
            network: { name: `cg-${tag}` },
          },
        ).pipe(
          Effect.flatMap(({ network }) =>
            withCleanupOnFailure(
              `network/v2.0/networks/${network.id}`,
              putTag(
                `network/v2.0/networks/${network.id}`,
                managedTag(tag),
              ).pipe(Effect.as(network.id)),
            ),
          ),
        );
      }),
    );

  const ensureSubnet = (
    tag: string,
    networkId: string,
  ): Effect.Effect<string, SelectelError> =>
    req<{ subnets: ReadonlyArray<{ id: string }> }>(
      "GET",
      `network/v2.0/subnets?tags=${encodeURIComponent(managedTag(tag))}`,
    ).pipe(
      Effect.flatMap(({ subnets }) => {
        const existing = subnets[0];
        if (existing !== undefined) return Effect.succeed(existing.id);
        return req<{ subnet: { id: string } }>("POST", "network/v2.0/subnets", {
          subnet: {
            name: `cg-${tag}`,
            network_id: networkId,
            ip_version: 4,
            cidr: "10.77.0.0/24",
            dns_nameservers: ["188.93.16.19", "188.93.17.19"],
          },
        }).pipe(
          Effect.flatMap(({ subnet }) =>
            withCleanupOnFailure(
              `network/v2.0/subnets/${subnet.id}`,
              putTag(`network/v2.0/subnets/${subnet.id}`, managedTag(tag)).pipe(
                Effect.as(subnet.id),
              ),
            ),
          ),
        );
      }),
    );

  const ensureRouter = (
    tag: string,
    externalNetworkId: string,
    subnetId: string,
  ): Effect.Effect<string, SelectelError> =>
    req<{ routers: ReadonlyArray<{ id: string }> }>(
      "GET",
      `network/v2.0/routers?tags=${encodeURIComponent(managedTag(tag))}`,
    ).pipe(
      Effect.flatMap(({ routers }) => {
        const existing = routers[0];
        if (existing !== undefined) return Effect.succeed(existing.id);
        return req<{ router: { id: string } }>("POST", "network/v2.0/routers", {
          router: {
            name: `cg-${tag}`,
            external_gateway_info: { network_id: externalNetworkId },
          },
        }).pipe(
          Effect.flatMap(({ router }) =>
            withRouterCleanupOnFailure(
              router.id,
              subnetId,
              req(
                "PUT",
                `network/v2.0/routers/${router.id}/add_router_interface`,
                {
                  subnet_id: subnetId,
                },
              ).pipe(
                Effect.flatMap(() =>
                  putTag(
                    `network/v2.0/routers/${router.id}`,
                    managedTag(tag),
                  ).pipe(Effect.as(router.id)),
                ),
              ),
            ),
          ),
        );
      }),
    );

  const ensureSecurityGroup = (
    tag: string,
  ): Effect.Effect<string, SelectelError> =>
    req<{ security_groups: ReadonlyArray<{ id: string }> }>(
      "GET",
      `network/v2.0/security-groups?tags=${encodeURIComponent(managedTag(tag))}`,
    ).pipe(
      Effect.flatMap(({ security_groups: groups }) => {
        const existing = groups[0];
        if (existing !== undefined) return Effect.succeed(existing.id);
        return req<{ security_group: { id: string } }>(
          "POST",
          "network/v2.0/security-groups",
          {
            security_group: {
              name: `cg-${tag}`,
              description: "GameCrate cloud autoscale",
            },
          },
        ).pipe(
          Effect.flatMap(({ security_group }) =>
            withCleanupOnFailure(
              `network/v2.0/security-groups/${security_group.id}`,
              Effect.forEach(
                securityGroupRules,
                (rule) =>
                  req("POST", "network/v2.0/security-group-rules", {
                    security_group_rule: {
                      security_group_id: security_group.id,
                      direction: "ingress",
                      ethertype: "IPv4",
                      remote_ip_prefix: "0.0.0.0/0",
                      ...rule,
                    },
                  }),
                { discard: true },
              ).pipe(
                Effect.flatMap(() =>
                  putTag(
                    `network/v2.0/security-groups/${security_group.id}`,
                    managedTag(tag),
                  ).pipe(Effect.as(security_group.id)),
                ),
              ),
            ),
          ),
        );
      }),
    );

  const ensureInfra = (tag: string): Effect.Effect<CloudInfra, SelectelError> =>
    Effect.gen(function* () {
      const externalNetworkId = yield* findExternalNetwork();
      const networkId = yield* ensureNetwork(tag);
      const subnetId = yield* ensureSubnet(tag, networkId);
      const routerId = yield* ensureRouter(tag, externalNetworkId, subnetId);
      const securityGroupId = yield* ensureSecurityGroup(tag);
      return {
        networkId,
        subnetId,
        routerId,
        securityGroupId,
        externalNetworkId,
      };
    });

  return {
    configured: true,
    createFloatingIp,
    associateFloatingIp,
    createServer,
    getServer,
    listServers,
    deleteServer,
    tagVolume,
    listVolumes,
    deleteVolume,
    listFloatingIps,
    deleteFloatingIp,
    floatingIpQuota,
    ensureInfra,
    tokenExpiresAt,
    consoleOutput,
  };
};

const make = (
  credentialsOpt: Option.Option<SelectelCredentials>,
  region: string,
): Effect.Effect<SelectelShape, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    if (Option.isNone(credentialsOpt)) return notConfiguredShape;
    const client = yield* HttpClient.HttpClient;
    return makeConfigured(client, credentialsOpt.value, region);
  });

export class Selectel extends Context.Service<Selectel, SelectelShape>()(
  "@cg/orchestrator/Selectel",
) {
  static readonly layer = (
    credentials: Option.Option<SelectelCredentials>,
    region = "ru-6",
  ): Layer.Layer<Selectel, never, HttpClient.HttpClient> =>
    Layer.effect(Selectel, make(credentials, region));

  /** Selectel без учётных данных: любой вызов → `notConfigured` (тесты, окружения без облака). */
  static readonly notConfigured: Layer.Layer<Selectel> = Layer.succeed(
    Selectel,
    notConfiguredShape,
  );
}
