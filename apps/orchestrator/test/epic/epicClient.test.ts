// Подменённый `HttpClient` записывает запросы и отвечает фикстурами, без сети. Пути и
// параметры — как в `src/epic/EpicClient.ts` (источники названы там: вход по коду устройства
// проверен вживую, остальное — `legendary/api/egs.py` 0.21.1).
import { describe, expect, it } from "bun:test";
import { Effect, Layer, Redacted } from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { EpicClient, EpicError } from "../../src/epic/EpicClient";

const SWITCH_ID = "98f7e42c2e3a4f86a74eb43fbb41ed39";
const SWITCH_SECRET = "0a2449a2-001a-451e-afec-3e812901c4d7";
const LAUNCHER_ID = "34a02cf8f4414e29b15921876da36f9a";
const LAUNCHER_SECRET = "daafbccc737745039dffe53d94fc76cf";

/** Тело формы (`application/x-www-form-urlencoded`), если оно есть. */
const formOf = (
  request: HttpClientRequest.HttpClientRequest,
): URLSearchParams => {
  const body = request.body;
  return body._tag === "Uint8Array" && body.text !== undefined
    ? new URLSearchParams(body.text)
    : new URLSearchParams();
};

const respondJson = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  body: unknown,
) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new Response(JSON.stringify(body), { status }),
    ),
  );

const run = <A, E>(
  effect: Effect.Effect<A, E, EpicClient>,
  client: HttpClient.HttpClient,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(EpicClient.layer),
      Effect.provide(Layer.succeed(HttpClient.HttpClient, client)),
    ),
  );

describe("EpicClient", () => {
  it("device flow: client credentials with Switch basic auth, deviceAuthorization with prompt=login", async () => {
    const requests: Array<{
      method: string;
      url: string;
      authorization: string | undefined;
      form: URLSearchParams;
    }> = [];

    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      requests.push({
        method: request.method,
        url: url.pathname,
        authorization: request.headers.authorization,
        form: formOf(request),
      });
      if (url.pathname === "/account/api/oauth/token")
        return respondJson(request, 200, {
          access_token: "switch-client-token",
          token_type: "bearer",
        });
      if (url.pathname === "/account/api/oauth/deviceAuthorization")
        return respondJson(request, 200, {
          device_code: "dc-1",
          user_code: "ABCD-EFGH",
          verification_uri: "https://www.epicgames.com/activate",
          verification_uri_complete:
            "https://www.epicgames.com/activate?userCode=ABCD-EFGH",
          expires_in: 600,
          interval: 10,
        });
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      const clientToken = yield* epic.switchClientToken();
      const device = yield* epic.deviceAuthorization(clientToken);
      return { clientToken, device };
    });

    const { clientToken, device } = await run(program, client);

    expect(Redacted.value(clientToken)).toBe("switch-client-token");
    expect(device).toEqual({
      deviceCode: expect.anything(),
      userCode: "ABCD-EFGH",
      verifyUrl: "https://www.epicgames.com/activate?userCode=ABCD-EFGH",
      expiresIn: 600,
      interval: 10,
    });
    expect(Redacted.value(device.deviceCode)).toBe("dc-1");

    const tokenCall = requests.find(
      (r) => r.url === "/account/api/oauth/token",
    );
    expect(tokenCall?.method).toBe("POST");
    expect(tokenCall?.authorization).toBe(
      `Basic ${Buffer.from(`${SWITCH_ID}:${SWITCH_SECRET}`).toString("base64")}`,
    );
    expect(tokenCall?.form.get("grant_type")).toBe("client_credentials");

    const deviceCall = requests.find(
      (r) => r.url === "/account/api/oauth/deviceAuthorization",
    );
    expect(deviceCall?.method).toBe("POST");
    expect(deviceCall?.authorization).toBe("Bearer switch-client-token");
    expect(deviceCall?.form.get("prompt")).toBe("login");
  });

  it("exchangeCode: GET /exchange with bearer access token, returns the code", async () => {
    let seenAuthorization: string | undefined;
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/account/api/oauth/exchange")
        throw new Error(`unexpected request ${request.method} ${request.url}`);
      seenAuthorization = request.headers.authorization;
      return respondJson(request, 200, { code: "exchange-code-value" });
    });

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* epic.exchangeCode(Redacted.make("switch-access-token"));
    });

    const code = await run(program, client);

    expect(seenAuthorization).toBe("Bearer switch-access-token");
    expect(Redacted.value(code)).toBe("exchange-code-value");
  });

  it("poll maps authorization_pending, slow_down and not_found", async () => {
    const codes = [
      "errors.com.epicgames.account.oauth.authorization_pending",
      "errors.com.epicgames.account.oauth.slow_down",
      "errors.com.epicgames.not_found",
    ];
    let call = 0;
    const requests: Array<{
      authorization: string | undefined;
      form: URLSearchParams;
    }> = [];
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/account/api/oauth/token")
        throw new Error(`unexpected request ${request.method} ${request.url}`);
      requests.push({
        authorization: request.headers.authorization,
        form: formOf(request),
      });
      const errorCode = codes[call]!;
      call += 1;
      return respondJson(request, 400, {
        errorCode,
        errorMessage: "irrelevant",
      });
    });

    const poll = (deviceCode: string) =>
      run(
        Effect.gen(function* () {
          const epic = yield* EpicClient;
          return yield* Effect.flip(
            epic.pollDeviceCode(Redacted.make(deviceCode)),
          );
        }),
        client,
      );

    const pending = await poll("dc-pending");
    expect(pending).toBeInstanceOf(EpicError);
    expect((pending as EpicError).kind).toBe("pending");

    const slowDown = await poll("dc-slow");
    expect((slowDown as EpicError).kind).toBe("slowDown");

    const expired = await poll("dc-expired");
    expect((expired as EpicError).kind).toBe("expired");

    // Каждый опрос — Basic-авторизация клиентом Switch, grant_type=device_code и сам код
    // устройства в теле (а не, например, случайно отправленный токену лаунчера или без кода).
    expect(requests).toHaveLength(3);
    for (const [index, deviceCode] of [
      "dc-pending",
      "dc-slow",
      "dc-expired",
    ].entries()) {
      expect(requests[index]?.authorization).toBe(
        `Basic ${Buffer.from(`${SWITCH_ID}:${SWITCH_SECRET}`).toString("base64")}`,
      );
      expect(requests[index]?.form.get("grant_type")).toBe("device_code");
      expect(requests[index]?.form.get("device_code")).toBe(deviceCode);
    }
  });

  it("launcherTokens uses launcher basic auth with exchange_code and eg1", async () => {
    const requests: Array<{
      authorization: string | undefined;
      form: URLSearchParams;
    }> = [];
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/account/api/oauth/token")
        throw new Error(`unexpected request ${request.method} ${request.url}`);
      requests.push({
        authorization: request.headers.authorization,
        form: formOf(request),
      });
      return respondJson(request, 200, {
        access_token: "launcher-access",
        expires_at: "2026-12-08T12:00:00.000Z",
        refresh_token: "launcher-refresh",
        refresh_expires_at: "2026-12-10T12:00:00.000Z",
        account_id: "acc-1",
        displayName: "Player1",
      });
    });

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* epic.launcherTokens(Redacted.make("exchange-code-1"));
    });

    const tokenSet = await run(program, client);

    expect(requests[0]?.authorization).toBe(
      `Basic ${Buffer.from(`${LAUNCHER_ID}:${LAUNCHER_SECRET}`).toString("base64")}`,
    );
    expect(requests[0]?.form.get("grant_type")).toBe("exchange_code");
    expect(requests[0]?.form.get("exchange_code")).toBe("exchange-code-1");
    expect(requests[0]?.form.get("token_type")).toBe("eg1");

    expect(Redacted.value(tokenSet.accessToken)).toBe("launcher-access");
    expect(tokenSet.accessExpiresAt).toEqual(
      new Date("2026-12-08T12:00:00.000Z"),
    );
    expect(Redacted.value(tokenSet.refreshToken)).toBe("launcher-refresh");
    expect(tokenSet.refreshExpiresAt).toEqual(
      new Date("2026-12-10T12:00:00.000Z"),
    );
    expect(tokenSet.accountId).toBe("acc-1");
    expect(tokenSet.displayName).toBe("Player1");
  });

  it("malformed 200 body → EpicError kind http, not a defect (access_token missing)", async () => {
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/account/api/oauth/token")
        throw new Error(`unexpected request ${request.method} ${request.url}`);
      // Без проверки схемы тело без `access_token` дало бы `Redacted.make(undefined)`
      // вместо `EpicError`.
      return respondJson(request, 200, { token_type: "bearer" });
    });

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* Effect.flip(epic.switchClientToken());
    });

    const error = await run(program, client);
    expect(error).toBeInstanceOf(EpicError);
    expect((error as EpicError).kind).toBe("http");
  });

  it("malformed 200 body → EpicError kind http, not a defect (unparseable expires_at)", async () => {
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/account/api/oauth/token")
        throw new Error(`unexpected request ${request.method} ${request.url}`);
      return respondJson(request, 200, {
        access_token: "launcher-access",
        expires_at: "not-a-date",
        refresh_token: "launcher-refresh",
        refresh_expires_at: "2026-12-10T12:00:00.000Z",
        account_id: "acc-1",
        displayName: "Player1",
      });
    });

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* Effect.flip(
        epic.launcherTokens(Redacted.make("exchange-code-1")),
      );
    });

    const error = await run(program, client);
    expect(error).toBeInstanceOf(EpicError);
    expect((error as EpicError).kind).toBe("http");
  });

  it("not_found on a non-poll endpoint is an ordinary http error, not expired", async () => {
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/account/api/oauth/token")
        throw new Error(`unexpected request ${request.method} ${request.url}`);
      return respondJson(request, 400, {
        errorCode: "errors.com.epicgames.not_found",
        errorMessage: "irrelevant",
      });
    });

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* Effect.flip(
        epic.refresh(Redacted.make("stale-refresh-token")),
      );
    });

    const error = await run(program, client);
    expect((error as EpicError).kind).toBe("http");
  });

  it("refresh invalid_grant → kind invalidGrant; 429 → rateLimited", async () => {
    let status = 400;
    let errorCode = "errors.com.epicgames.account.auth.invalid_grant";
    const requests: Array<{
      authorization: string | undefined;
      form: URLSearchParams;
    }> = [];
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/account/api/oauth/token")
        throw new Error(`unexpected request ${request.method} ${request.url}`);
      requests.push({
        authorization: request.headers.authorization,
        form: formOf(request),
      });
      return respondJson(request, status, {
        errorCode,
        errorMessage: "irrelevant",
      });
    });

    const callRefresh = () =>
      run(
        Effect.gen(function* () {
          const epic = yield* EpicClient;
          return yield* Effect.flip(
            epic.refresh(Redacted.make("stale-refresh-token")),
          );
        }),
        client,
      );

    const invalidGrant = await callRefresh();
    expect((invalidGrant as EpicError).kind).toBe("invalidGrant");

    status = 429;
    errorCode = "errors.com.epicgames.common.throttled";
    const rateLimited = await callRefresh();
    expect((rateLimited as EpicError).kind).toBe("rateLimited");
    expect((rateLimited as EpicError).status).toBe(429);

    // Basic-авторизация клиентом лаунчера (не Switch), grant_type=refresh_token,
    // token_type=eg1 (как в успешном обмене) и сам refresh-токен в теле на каждый вызов.
    expect(requests).toHaveLength(2);
    for (const call of requests) {
      expect(call.authorization).toBe(
        `Basic ${Buffer.from(`${LAUNCHER_ID}:${LAUNCHER_SECRET}`).toString("base64")}`,
      );
      expect(call.form.get("grant_type")).toBe("refresh_token");
      expect(call.form.get("refresh_token")).toBe("stale-refresh-token");
      expect(call.form.get("token_type")).toBe("eg1");
    }
  });

  it("assets parse appName, namespace, catalogItemId, buildVersion", async () => {
    let seenSearch = "";
    const client = HttpClient.make((request, resolvedUrl) => {
      if (resolvedUrl.pathname !== "/launcher/api/public/assets/Windows")
        throw new Error(`unexpected request ${request.method} ${request.url}`);
      seenSearch = resolvedUrl.search;
      return respondJson(request, 200, [
        {
          appName: "GameOne",
          namespace: "ns1",
          catalogItemId: "cat1",
          buildVersion: "1.0.0",
          labelName: "Live-1",
        },
        {
          appName: "GameTwo",
          namespace: "ns2",
          catalogItemId: "cat2",
          buildVersion: "2.0.0",
        },
      ]);
    });

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* epic.assets(Redacted.make("access-tok"));
    });

    const list = await run(program, client);

    expect(seenSearch).toBe("?label=Live");
    expect(list).toEqual([
      {
        appName: "GameOne",
        namespace: "ns1",
        catalogItemId: "cat1",
        buildVersion: "1.0.0",
      },
      {
        appName: "GameTwo",
        namespace: "ns2",
        catalogItemId: "cat2",
        buildVersion: "2.0.0",
      },
    ]);
  });

  it("catalog item maps mainGameItem, categories and ThirdPartyManagedApp", async () => {
    let seenSearch = "";
    const client = HttpClient.make((request, resolvedUrl) => {
      if (
        resolvedUrl.pathname !== "/catalog/api/shared/namespace/ns1/bulk/items"
      )
        throw new Error(`unexpected request ${request.method} ${request.url}`);
      seenSearch = resolvedUrl.search;
      return respondJson(request, 200, {
        cat1: {
          id: "cat1",
          title: "Game One",
          description: "A game",
          developer: "Studio",
          keyImages: [
            {
              type: "DieselStoreFrontWide",
              url: "https://example.invalid/a.png",
            },
          ],
          categories: [{ path: "games" }, { path: "games/edition" }],
          mainGameItem: { id: "main-1" },
          customAttributes: {
            ThirdPartyManagedApp: { type: "STRING", value: "Origin" },
          },
        },
        cat2: {
          id: "cat2",
          title: "Game Two",
          description: null,
          developer: null,
          keyImages: [],
          categories: [],
          customAttributes: {},
        },
      });
    });

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* epic.catalogItems(Redacted.make("access-tok"), "ns1", [
        "cat1",
        "cat2",
      ]);
    });

    const items = await run(program, client);

    expect(seenSearch).toContain("id=cat1");
    expect(seenSearch).toContain("id=cat2");
    expect(seenSearch).toContain("includeDLCDetails=true");
    expect(seenSearch).toContain("includeMainGameDetails=true");
    expect(seenSearch).toContain("country=US");
    expect(seenSearch).toContain("locale=ru");

    const item1 = items.find((i) => i.id === "cat1");
    expect(item1).toEqual({
      id: "cat1",
      title: "Game One",
      description: "A game",
      developer: "Studio",
      keyImages: [
        { type: "DieselStoreFrontWide", url: "https://example.invalid/a.png" },
      ],
      categories: ["games", "games/edition"],
      mainGameItemId: "main-1",
      thirdParty: "Origin",
    });

    const item2 = items.find((i) => i.id === "cat2");
    expect(item2).toEqual({
      id: "cat2",
      title: "Game Two",
      description: null,
      developer: null,
      keyImages: [],
      categories: [],
      mainGameItemId: null,
      thirdParty: null,
    });
  });

  it("killSession: 200 succeeds, 404 is treated as success", async () => {
    let seenPath = "";
    let status = 200;
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      seenPath = url.pathname;
      return respondJson(request, status, {});
    });

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* epic.killSession(Redacted.make("session-token"));
    });

    await run(program, client);
    expect(seenPath).toBe("/account/api/oauth/sessions/kill/session-token");

    status = 404;
    await expect(run(program, client)).resolves.toBeUndefined();
  });

  it("http error keeps Epic errorMessage for logs, without token-like values and capped", async () => {
    const secretCode = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    let errorMessage = `Sorry the exchange code ${secretCode} was not found. It is possible that it was no longer valid`;
    const client = HttpClient.make((request) =>
      respondJson(request, 400, {
        errorCode: "errors.com.epicgames.account.oauth.exchange_code_not_found",
        errorMessage,
      }),
    );
    const callLauncher = () =>
      run(
        Effect.gen(function* () {
          const epic = yield* EpicClient;
          return yield* Effect.flip(
            epic.launcherTokens(Redacted.make(secretCode)),
          );
        }),
        client,
      );

    const error = (await callLauncher()) as EpicError;
    expect(error.errorCode).toBe(
      "errors.com.epicgames.account.oauth.exchange_code_not_found",
    );
    expect(error.errorMessage).toBe(
      "Sorry the exchange code *** was not found. It is possible that it was no longer valid",
    );
    expect(JSON.stringify(error)).not.toContain(secretCode);

    // Длинный текст Epic — не больше 200 символов.
    errorMessage = "x ".repeat(300);
    const long = (await callLauncher()) as EpicError;
    expect(long.errorMessage?.length).toBeLessThanOrEqual(200);
  });

  it("corrective_action_required keeps correctiveAction, drops continuation", async () => {
    const continuation = "c0ffee11c0ffee22c0ffee33c0ffee44";
    let correctiveAction: unknown = "PRIVACY_POLICY_ACCEPTANCE";
    const client = HttpClient.make((request) =>
      respondJson(request, 400, {
        errorCode: "errors.com.epicgames.oauth.corrective_action_required",
        errorMessage: "Corrective action is required to continue.",
        correctiveAction,
        continuation,
      }),
    );
    const callLauncher = () =>
      run(
        Effect.gen(function* () {
          const epic = yield* EpicClient;
          return yield* Effect.flip(
            epic.launcherTokens(Redacted.make("exchange")),
          );
        }),
        client,
      ) as Promise<EpicError>;

    const error = await callLauncher();
    expect(error.kind).toBe("http");
    expect(error.correctiveAction).toBe("PRIVACY_POLICY_ACCEPTANCE");
    expect(JSON.stringify(error)).not.toContain(continuation);

    // Не константа (вдруг Epic положит туда токен или текст) — не берём.
    correctiveAction = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    expect((await callLauncher()).correctiveAction).toBeNull();
    correctiveAction = 42;
    expect((await callLauncher()).correctiveAction).toBeNull();
  });

  it("errorMessage is null when the error body has none", async () => {
    const client = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response("Bad Gateway", { status: 502 }),
        ),
      ),
    );
    const error = await run(
      Effect.gen(function* () {
        const epic = yield* EpicClient;
        return yield* Effect.flip(epic.switchClientToken());
      }),
      client,
    );
    expect((error as EpicError).kind).toBe("http");
    expect((error as EpicError).status).toBe(502);
    expect((error as EpicError).errorMessage ?? null).toBeNull();
  });

  it("errors never contain tokens (String(error) is clean even when the request carried one)", async () => {
    const client = HttpClient.make((request) =>
      respondJson(request, 400, {
        errorCode: "errors.com.epicgames.account.auth.invalid_grant",
        errorMessage: "should not matter",
      }),
    );

    const secretToken = "s3cr3t-refresh-token-value";
    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* Effect.flip(epic.refresh(Redacted.make(secretToken)));
    });

    const error = await run(program, client);
    expect(String(error)).not.toContain(secretToken);
    expect(JSON.stringify(error)).not.toContain(secretToken);
  });

  it("errors never contain tokens: killSession transport failure (token is in the URL path)", async () => {
    const secretToken = "s3cr3t-session-token-in-the-path";
    const client = HttpClient.make((request) =>
      // Отказ транспорта (не HTTP-ответ): `TransportError.message` включает URL запроса
      // (`UrlParams.redactUrl` редактирует только query, не путь) — токен в пути killSession
      // не должен долетать до `EpicError` ни через него, ни как-то иначе.
      Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            description: "connection reset",
          }),
        }),
      ),
    );

    const program = Effect.gen(function* () {
      const epic = yield* EpicClient;
      return yield* Effect.flip(epic.killSession(Redacted.make(secretToken)));
    });

    const error = await run(program, client);
    expect(error).toBeInstanceOf(EpicError);
    expect((error as EpicError).kind).toBe("network");
    expect(String(error)).not.toContain(secretToken);
    expect(JSON.stringify(error)).not.toContain(secretToken);
  });
});
