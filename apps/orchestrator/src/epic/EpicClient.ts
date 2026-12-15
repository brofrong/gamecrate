// HTTP-клиент Epic Games Store: вход по коду устройства (как у официального лаунчера на
// приставке/ТВ, без пароля в браузере оркестратора), обмен кодов, продление сессии, каталог и
// список купленных игр. Пути/параметры и клиентские пары — как в `legendary/api/egs.py` 0.21.1:
// клиент Switch (`SWITCH_*`) — только вход по коду устройства, клиент Launcher (`LAUNCHER_*`) —
// всё остальное (ровно как в Legendary, который так и переключает `_oauth_basic`).
// Токены и коды — `Redacted`: нигде, кроме построения запроса (где `Redacted` разворачивается
// самим `effect/http`, см. `bearerToken`/`basicAuth`/`bodyUrlParams`), их значение не всплывает —
// `EpicError` несёт только код/статус ошибки Epic и очищенный текст ошибки (`safeErrorMessage`),
// никогда — содержимое запроса.
import { Context, Data, Effect, Layer, Redacted, Result, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

const ACC =
  "https://account-public-service-prod.ol.epicgames.com/account/api/oauth";
const LAUNCHER_HOST =
  "https://launcher-public-service-prod06.ol.epicgames.com/launcher/api/public";
const CATALOG_HOST =
  "https://catalog-public-service-prod06.ol.epicgames.com/catalog/api/shared";

/** Вход по коду устройства — только этим клиентом (деталь протокола Epic, не наша). */
const SWITCH_ID = "98f7e42c2e3a4f86a74eb43fbb41ed39";
const SWITCH_SECRET = "0a2449a2-001a-451e-afec-3e812901c4d7";
/** Всё остальное (обмен кодов, продление, killSession) — клиентом лаунчера. */
const LAUNCHER_ID = "34a02cf8f4414e29b15921876da36f9a";
const LAUNCHER_SECRET = "daafbccc737745039dffe53d94fc76cf";

/** Как у Legendary 0.21.1 (`legendary/api/egs.py`, `EPCAPI._user_agent`) — некоторые ответы Epic
 * зависят от клиента, который их спрашивает. */
const USER_AGENT =
  "UELauncher/11.0.1-14907503+++Portal+Release-Live Windows/10.0.19041.1.256.64bit";

export class EpicError extends Data.TaggedError("EpicError")<{
  readonly kind:
    | "invalidGrant"
    | "pending"
    | "slowDown"
    | "expired"
    | "rateLimited"
    | "http"
    | "network";
  readonly status: number | null;
  readonly errorCode: string | null;
  /**
   * `errorMessage` из тела ответа Epic — только для логов (`safeErrorMessage`: без похожих на
   * токены/коды значений, не длиннее `ERROR_MESSAGE_MAX`); нет поля или `null` — Epic его не
   * прислал (или ошибка не HTTP).
   */
  readonly errorMessage?: string | null;
  /**
   * `correctiveAction` Epic при `corrective_action_required`: что владелец должен сделать в
   * аккаунте (`PRIVACY_POLICY_ACCEPTANCE`, `DATE_OF_BIRTH`, …). Только `CONSTANT_CASE`, иначе `null`.
   */
  readonly correctiveAction?: string | null;
}> {}

export interface EpicTokenSet {
  readonly accessToken: Redacted.Redacted<string>;
  readonly accessExpiresAt: Date;
  readonly refreshToken: Redacted.Redacted<string>;
  readonly refreshExpiresAt: Date;
  readonly accountId: string;
  readonly displayName: string;
}

export interface EpicDeviceAuthorization {
  readonly deviceCode: Redacted.Redacted<string>;
  readonly userCode: string;
  readonly verifyUrl: string;
  readonly expiresIn: number;
  readonly interval: number;
}

export interface EpicAsset {
  readonly appName: string;
  readonly namespace: string;
  readonly catalogItemId: string;
  readonly buildVersion: string;
}

export interface EpicCatalogItem {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly developer: string | null;
  readonly keyImages: ReadonlyArray<{
    readonly type: string;
    readonly url: string;
  }>;
  readonly categories: ReadonlyArray<string>;
  readonly mainGameItemId: string | null;
  readonly thirdParty: string | null;
}

/** Предел длины `errorMessage` Epic в `EpicError` (для логов хватает начала). */
const ERROR_MESSAGE_MAX = 200;

/**
 * Похожее на токен/код значение: 16+ символов подряд без пробелов и точек из алфавита токенов
 * Epic (hex-коды обмена и устройства, сегменты `eg1~…`/JWT). Обычные слова текста Epic короче.
 */
const TOKEN_LIKE = /[A-Za-z0-9_~+/=-]{16,}/g;

/**
 * Текст ошибки Epic, пригодный для логов: Epic может процитировать в нём присланное значение
 * (код обмена, код устройства) — такие значения заменяются на `***`, текст обрезается до
 * `ERROR_MESSAGE_MAX`.
 */
const safeErrorMessage = (message: string): string =>
  message.replace(TOKEN_LIKE, "***").slice(0, ERROR_MESSAGE_MAX);

/** Имя действия Epic в `correctiveAction` — константа; всё прочее в логи и игроку не идёт. */
const CORRECTIVE_ACTION = /^[A-Z][A-Z0-9_]{0,63}$/;

interface ErrorFields {
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly correctiveAction: string | null;
}

/**
 * Код, текст и `correctiveAction` ошибки из тела ответа Epic, если они есть (сама форма тела —
 * без доверия заранее); текст — через `safeErrorMessage`. Рядом с `correctiveAction` Epic
 * присылает `continuation` — токен продолжения, его не берём.
 */
const errorFieldsOf = (text: string): ErrorFields => {
  try {
    const body = JSON.parse(text) as {
      errorCode?: unknown;
      errorMessage?: unknown;
      correctiveAction?: unknown;
    };
    return {
      errorCode: typeof body.errorCode === "string" ? body.errorCode : null,
      errorMessage:
        typeof body.errorMessage === "string"
          ? safeErrorMessage(body.errorMessage)
          : null,
      correctiveAction:
        typeof body.correctiveAction === "string" &&
        CORRECTIVE_ACTION.test(body.correctiveAction)
          ? body.correctiveAction
          : null,
    };
  } catch {
    return { errorCode: null, errorMessage: null, correctiveAction: null };
  }
};

/**
 * HTTP-статус/код ошибки Epic → `EpicError`. 429 — `rateLimited` независимо от кода; иначе —
 * по `errorCode` (суффиксом, т. к. Epic отдаёт разные префиксы `errors.com.epicgames.*` для
 * одного смысла в разных сервисах). Неизвестный код — `http` (вызывающий решает, что делать).
 * `errors.com.epicgames.not_found` сюда НЕ входит: этот код означает «истёк» только в ответ на
 * опрос кода устройства (см. `classifyPoll`), на остальных эндпойнтах это обычная `http`-ошибка
 * (например «такого ресурса нет» в каталоге) — не путать два разных смысла одного кода Epic.
 */
const classify = (status: number, text: string): EpicError => {
  const fields = errorFieldsOf(text);
  const { errorCode } = fields;
  if (status === 429)
    return new EpicError({
      kind: "rateLimited",
      status,
      ...fields,
    });
  if (errorCode !== null) {
    if (errorCode.endsWith("authorization_pending"))
      return new EpicError({
        kind: "pending",
        status,
        ...fields,
      });
    if (errorCode.endsWith("slow_down"))
      return new EpicError({
        kind: "slowDown",
        status,
        ...fields,
      });
    if (
      errorCode.endsWith("invalid_grant") ||
      errorCode.endsWith("invalid_refresh_token") ||
      errorCode.endsWith("invalid_token")
    )
      return new EpicError({
        kind: "invalidGrant",
        status,
        ...fields,
      });
  }
  return new EpicError({ kind: "http", status, ...fields });
};

/** Только для опроса кода устройства: Epic отвечает `errors.com.epicgames.not_found`, когда
 * код устройства истёк или никогда не существовал (а не когда это обычный HTTP-404 ресурса). */
const classifyPoll = (status: number, text: string): EpicError => {
  const error = classify(status, text);
  return error.errorCode === "errors.com.epicgames.not_found"
    ? new EpicError({
        kind: "expired",
        status: error.status,
        errorCode: error.errorCode,
        errorMessage: error.errorMessage ?? null,
      })
    : error;
};

interface RawResponse {
  readonly status: number;
  readonly text: string;
}

/** Предел ожидания одного запроса — как у `Selectel.sendOnce`, по той же причине. */
const REQUEST_TIMEOUT_SECONDS = 45;

/** Один сетевой вызов; транспорт/отсутствие ответа за отведённое время → `EpicError` `network`. */
const sendOnce = (
  client: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<RawResponse, EpicError> =>
  client
    .execute(HttpClientRequest.setHeader(request, "User-Agent", USER_AGENT))
    .pipe(
      Effect.flatMap((response) =>
        response.text.pipe(
          Effect.map((text) => ({ status: response.status, text })),
        ),
      ),
      Effect.timeout(`${REQUEST_TIMEOUT_SECONDS} seconds`),
      Effect.catch(() =>
        Effect.fail(
          new EpicError({ kind: "network", status: null, errorCode: null }),
        ),
      ),
    );

/** Выполнить запрос и сразу разобрать ошибку Epic (статус ≥ 400) через `classify` (или другой
 * классификатор — см. `classifyPoll` для опроса кода устройства). */
const req = (
  client: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
  classifyError: (status: number, text: string) => EpicError = classify,
): Effect.Effect<RawResponse, EpicError> =>
  sendOnce(client, request).pipe(
    Effect.flatMap((response) =>
      response.status >= 400
        ? Effect.fail(classifyError(response.status, response.text))
        : Effect.succeed(response),
    ),
  );

/**
 * Тело успешного (< 400) ответа как значение схемы `Schema`. Любая неожиданная форма —
 * непарсящийся JSON, отсутствующее поле, неверный тип — даёт `EpicError{kind:"http"}`, как и
 * HTTP-ошибка. В `EpicError` при этом НЕ попадает ни исходное тело, ни текст ошибки схемы: оба
 * могут процитировать значение проверяемого поля, а в ответах с токенами это и есть сам токен.
 * `errorCode` на этом пути — не код Epic, а свой короткий ярлык места декодирования (для логов).
 */
const decodeBody = <A>(
  decode: (raw: unknown) => Result.Result<A, unknown>,
  response: RawResponse,
  errorCode: string,
): Effect.Effect<A, EpicError> => {
  let raw: unknown;
  try {
    raw = JSON.parse(response.text);
  } catch {
    return Effect.fail(
      new EpicError({ kind: "http", status: response.status, errorCode }),
    );
  }
  const result = decode(raw);
  return Result.isSuccess(result)
    ? Effect.succeed(result.success)
    : Effect.fail(
        new EpicError({ kind: "http", status: response.status, errorCode }),
      );
};

const tokenUrl = `${ACC}/token`;

/** `POST {ACC}/token` c `grant_type=client_credentials`/`device_code` — ответ как у обычного
 * входа (`access_token`); та же форма у client_credentials и у опроса кода устройства. */
const SwitchTokenSchema = Schema.Struct({
  access_token: Schema.String,
});
const decodeSwitchToken = Schema.decodeUnknownResult(SwitchTokenSchema);

const switchClientToken = (
  client: HttpClient.HttpClient,
): Effect.Effect<Redacted.Redacted<string>, EpicError> =>
  req(
    client,
    HttpClientRequest.post(tokenUrl).pipe(
      HttpClientRequest.basicAuth(SWITCH_ID, SWITCH_SECRET),
      HttpClientRequest.bodyUrlParams({ grant_type: "client_credentials" }),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      decodeBody(decodeSwitchToken, response, "decode_error:switch_token"),
    ),
    Effect.map((body) => Redacted.make(body.access_token)),
  );

const DeviceAuthorizationSchema = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.optional(Schema.String),
  expires_in: Schema.Number,
  interval: Schema.Number,
});
const decodeDeviceAuthorization = Schema.decodeUnknownResult(
  DeviceAuthorizationSchema,
);

const deviceAuthorization = (
  client: HttpClient.HttpClient,
  clientToken: Redacted.Redacted<string>,
): Effect.Effect<EpicDeviceAuthorization, EpicError> =>
  req(
    client,
    HttpClientRequest.post(`${ACC}/deviceAuthorization`).pipe(
      HttpClientRequest.bearerToken(clientToken),
      HttpClientRequest.bodyUrlParams({ prompt: "login" }),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      decodeBody(
        decodeDeviceAuthorization,
        response,
        "decode_error:device_authorization",
      ),
    ),
    Effect.map((body) => ({
      deviceCode: Redacted.make(body.device_code),
      userCode: body.user_code,
      verifyUrl: body.verification_uri_complete ?? body.verification_uri,
      expiresIn: body.expires_in,
      interval: body.interval,
    })),
  );

const pollDeviceCode = (
  client: HttpClient.HttpClient,
  deviceCode: Redacted.Redacted<string>,
): Effect.Effect<Redacted.Redacted<string>, EpicError> =>
  req(
    client,
    HttpClientRequest.post(tokenUrl).pipe(
      HttpClientRequest.basicAuth(SWITCH_ID, SWITCH_SECRET),
      HttpClientRequest.bodyUrlParams({
        grant_type: "device_code",
        device_code: deviceCode,
      }),
    ),
    classifyPoll,
  ).pipe(
    Effect.flatMap((response) =>
      decodeBody(decodeSwitchToken, response, "decode_error:switch_token"),
    ),
    Effect.map((body) => Redacted.make(body.access_token)),
  );

const ExchangeSchema = Schema.Struct({
  code: Schema.String,
});
const decodeExchange = Schema.decodeUnknownResult(ExchangeSchema);

const exchangeCode = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
): Effect.Effect<Redacted.Redacted<string>, EpicError> =>
  req(
    client,
    HttpClientRequest.get(`${ACC}/exchange`).pipe(
      HttpClientRequest.bearerToken(accessToken),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      decodeBody(decodeExchange, response, "decode_error:exchange"),
    ),
    Effect.map((body) => Redacted.make(body.code)),
  );

const LauncherTokenSchema = Schema.Struct({
  access_token: Schema.String,
  expires_at: Schema.String,
  refresh_token: Schema.String,
  refresh_expires_at: Schema.String,
  account_id: Schema.String,
  displayName: Schema.String,
});
const decodeLauncherToken = Schema.decodeUnknownResult(LauncherTokenSchema);

/** `expires_at`/`refresh_expires_at` — строки из тела, которые уже прошли схему (значит, это
 * строки), но не факт, что их можно разобрать как дату: битая дата → та же `EpicError`, что и
 * остальные ошибки формы ответа (см. `decodeBody`), а не тихий `Invalid Date` в `EpicTokenSet`. */
const toTokenSet = (
  body: Schema.Schema.Type<typeof LauncherTokenSchema>,
  response: RawResponse,
): Effect.Effect<EpicTokenSet, EpicError> => {
  const accessExpiresAt = new Date(body.expires_at);
  const refreshExpiresAt = new Date(body.refresh_expires_at);
  if (
    Number.isNaN(accessExpiresAt.getTime()) ||
    Number.isNaN(refreshExpiresAt.getTime())
  )
    return Effect.fail(
      new EpicError({
        kind: "http",
        status: response.status,
        errorCode: "decode_error:launcher_token_dates",
      }),
    );
  return Effect.succeed({
    accessToken: Redacted.make(body.access_token),
    accessExpiresAt,
    refreshToken: Redacted.make(body.refresh_token),
    refreshExpiresAt,
    accountId: body.account_id,
    displayName: body.displayName,
  });
};

/** Клиент лаунчера: `grant_type=exchange_code`/`refresh_token`, всегда `token_type=eg1`. */
const launcherToken = (
  client: HttpClient.HttpClient,
  params: Record<string, string | Redacted.Redacted<string>>,
): Effect.Effect<EpicTokenSet, EpicError> =>
  req(
    client,
    HttpClientRequest.post(tokenUrl).pipe(
      HttpClientRequest.basicAuth(LAUNCHER_ID, LAUNCHER_SECRET),
      HttpClientRequest.bodyUrlParams({ ...params, token_type: "eg1" }),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      decodeBody(
        decodeLauncherToken,
        response,
        "decode_error:launcher_token",
      ).pipe(Effect.flatMap((body) => toTokenSet(body, response))),
    ),
  );

const launcherTokens = (
  client: HttpClient.HttpClient,
  exchangeCodeValue: Redacted.Redacted<string>,
): Effect.Effect<EpicTokenSet, EpicError> =>
  launcherToken(client, {
    grant_type: "exchange_code",
    exchange_code: exchangeCodeValue,
  });

const refresh = (
  client: HttpClient.HttpClient,
  refreshToken: Redacted.Redacted<string>,
): Effect.Effect<EpicTokenSet, EpicError> =>
  launcherToken(client, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });

const AssetSchema = Schema.Struct({
  appName: Schema.String,
  namespace: Schema.String,
  catalogItemId: Schema.String,
  buildVersion: Schema.String,
});
const decodeAssets = Schema.decodeUnknownResult(Schema.Array(AssetSchema));

const assets = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
): Effect.Effect<ReadonlyArray<EpicAsset>, EpicError> =>
  req(
    client,
    HttpClientRequest.get(`${LAUNCHER_HOST}/assets/Windows`).pipe(
      HttpClientRequest.bearerToken(accessToken),
      HttpClientRequest.setUrlParams({ label: "Live" }),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      decodeBody(decodeAssets, response, "decode_error:assets"),
    ),
    Effect.map((list) =>
      list.map((item) => ({
        appName: item.appName,
        namespace: item.namespace,
        catalogItemId: item.catalogItemId,
        buildVersion: item.buildVersion,
      })),
    ),
  );

/** Только поля, которые код читает в `toCatalogItem` (остальные Epic-поля не проверяем —
 * `onExcessProperty` схемы по умолчанию их просто игнорирует, см. `Schema.Struct`). */
const CatalogItemSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  developer: Schema.optional(Schema.NullOr(Schema.String)),
  keyImages: Schema.optional(
    Schema.Array(Schema.Struct({ type: Schema.String, url: Schema.String })),
  ),
  categories: Schema.optional(
    Schema.Array(Schema.Struct({ path: Schema.String })),
  ),
  mainGameItem: Schema.optional(Schema.Struct({ id: Schema.String })),
  customAttributes: Schema.optional(
    Schema.Struct({
      ThirdPartyManagedApp: Schema.optional(
        Schema.Struct({ value: Schema.optional(Schema.String) }),
      ),
    }),
  ),
});
const decodeCatalogResponse = Schema.decodeUnknownResult(
  Schema.Record(Schema.String, CatalogItemSchema),
);

const toCatalogItem = (
  raw: Schema.Schema.Type<typeof CatalogItemSchema>,
): EpicCatalogItem => ({
  id: raw.id,
  title: raw.title,
  description: raw.description ?? null,
  developer: raw.developer ?? null,
  keyImages: raw.keyImages ?? [],
  categories: (raw.categories ?? []).map((category) => category.path),
  mainGameItemId: raw.mainGameItem?.id ?? null,
  thirdParty: raw.customAttributes?.ThirdPartyManagedApp?.value ?? null,
});

const catalogItems = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  namespace: string,
  ids: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<EpicCatalogItem>, EpicError> =>
  req(
    client,
    HttpClientRequest.get(
      `${CATALOG_HOST}/namespace/${encodeURIComponent(namespace)}/bulk/items`,
    ).pipe(
      HttpClientRequest.bearerToken(accessToken),
      HttpClientRequest.setUrlParams({
        id: ids,
        includeDLCDetails: true,
        includeMainGameDetails: true,
        country: "US",
        locale: "ru",
      }),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      decodeBody(decodeCatalogResponse, response, "decode_error:catalog"),
    ),
    Effect.map((body) => Object.values(body).map(toCatalogItem)),
  );

/** `DELETE {ACC}/sessions/kill/{token}` — токен сессии идёт и в путь, и в заголовок (так у
 * Legendary); 404 — сессии уже нет, это успех.
 * Токен в пути попал бы в адрес спана трассировки (`effect/http` пишет `request.url` как есть,
 * `UrlParams.redactUrl` правит только query). Трассировки сейчас нет; появится — для этого
 * запроса её надо выключить явно (`HttpClient.TracerDisabledWhen`); заранее не заводим: в
 * проекте им никто не пользуется, непроверенное поведение дороже. */
const killSession = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
): Effect.Effect<void, EpicError> =>
  sendOnce(
    client,
    HttpClientRequest.delete(
      `${ACC}/sessions/kill/${Redacted.value(accessToken)}`,
    ).pipe(HttpClientRequest.bearerToken(accessToken)),
  ).pipe(
    Effect.flatMap((response) =>
      response.status === 404 || response.status < 400
        ? Effect.void
        : Effect.fail(classify(response.status, response.text)),
    ),
  );

export interface EpicClientShape {
  readonly switchClientToken: () => Effect.Effect<
    Redacted.Redacted<string>,
    EpicError
  >;
  readonly deviceAuthorization: (
    clientToken: Redacted.Redacted<string>,
  ) => Effect.Effect<EpicDeviceAuthorization, EpicError>;
  readonly pollDeviceCode: (
    deviceCode: Redacted.Redacted<string>,
  ) => Effect.Effect<Redacted.Redacted<string>, EpicError>;
  readonly exchangeCode: (
    accessToken: Redacted.Redacted<string>,
  ) => Effect.Effect<Redacted.Redacted<string>, EpicError>;
  readonly launcherTokens: (
    exchangeCode: Redacted.Redacted<string>,
  ) => Effect.Effect<EpicTokenSet, EpicError>;
  readonly refresh: (
    refreshToken: Redacted.Redacted<string>,
  ) => Effect.Effect<EpicTokenSet, EpicError>;
  readonly assets: (
    accessToken: Redacted.Redacted<string>,
  ) => Effect.Effect<ReadonlyArray<EpicAsset>, EpicError>;
  readonly catalogItems: (
    accessToken: Redacted.Redacted<string>,
    namespace: string,
    ids: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<EpicCatalogItem>, EpicError>;
  readonly killSession: (
    accessToken: Redacted.Redacted<string>,
  ) => Effect.Effect<void, EpicError>;
}

const make = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  return {
    switchClientToken: () => switchClientToken(client),
    deviceAuthorization: (clientToken) =>
      deviceAuthorization(client, clientToken),
    pollDeviceCode: (deviceCode) => pollDeviceCode(client, deviceCode),
    exchangeCode: (accessToken) => exchangeCode(client, accessToken),
    launcherTokens: (exchangeCodeValue) =>
      launcherTokens(client, exchangeCodeValue),
    refresh: (refreshToken) => refresh(client, refreshToken),
    assets: (accessToken) => assets(client, accessToken),
    catalogItems: (accessToken, namespace, ids) =>
      catalogItems(client, accessToken, namespace, ids),
    killSession: (accessToken) => killSession(client, accessToken),
  } satisfies EpicClientShape;
});

export class EpicClient extends Context.Service<EpicClient, EpicClientShape>()(
  "@cg/orchestrator/EpicClient",
) {
  static readonly layer: Layer.Layer<EpicClient, never, HttpClient.HttpClient> =
    Layer.effect(EpicClient, make);
}
