// Клиент Selectel (OpenStack API): тесты на подменённом `HttpClient`, который записывает запросы
// и отвечает фикстурами — никаких настоящих сетевых вызовов. Пути и тела тел — как в
// `deploy/selectel/measure-instance-start.sh` (известно рабочий сценарий), кроме мест, где задача
// явно требует другое (см. Selectel.ts).
import { describe, expect, it } from "bun:test";
import { Effect, Fiber, Layer, Option, Redacted } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import {
  Selectel,
  SelectelError,
  type SelectelCredentials,
} from "../src/cloud/Selectel";

const farFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString();

const tokenCredentials = (token: string): SelectelCredentials => ({
  _tag: "Token",
  token: Redacted.make(token),
  projectId: "proj-1",
});

const passwordCredentials: SelectelCredentials = {
  _tag: "Password",
  accountId: "123456",
  projectId: "proj-1",
  username: "svc",
  password: Redacted.make("secret"),
};

/** Тело JSON-запроса, если оно есть — читает `HttpBody.Uint8Array.text` без декодирования байт. */
const bodyOf = (request: HttpClientRequest.HttpClientRequest): unknown => {
  const body = request.body;
  return body._tag === "Uint8Array" && body.text !== undefined
    ? JSON.parse(body.text)
    : undefined;
};

const respondJson = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new Response(JSON.stringify(body), { status, headers }),
    ),
  );

const respondText = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  text: string,
  headers: Record<string, string> = {},
) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new Response(text, { status, headers }),
    ),
  );

const run = <A, E>(
  effect: Effect.Effect<A, E, Selectel>,
  credentials: Option.Option<SelectelCredentials>,
  client: HttpClient.HttpClient,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(Selectel.layer(credentials)),
      Effect.provide(Layer.succeed(HttpClient.HttpClient, client)),
    ),
  );

describe("Selectel", () => {
  it("password auth caches token until 5 min before expiry and retries once on 401", async () => {
    let identityCalls = 0;
    let serverCalls = 0;
    let force401 = false;

    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname === "/identity/v3/auth/tokens") {
        identityCalls += 1;
        return respondJson(
          request,
          201,
          { token: { expires_at: farFuture } },
          { "X-Subject-Token": `token-${identityCalls}` },
        );
      }
      if (url.pathname === "/compute/v2.1/servers/s1") {
        serverCalls += 1;
        if (force401 && serverCalls === 3) {
          force401 = false;
          return respondText(request, 401, "Unauthorized");
        }
        return respondJson(request, 200, {
          server: { id: "s1", name: "s1", status: "ACTIVE" },
        });
      }
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });

    const program = Effect.gen(function* () {
      const selectel = yield* Selectel;
      yield* selectel.getServer("s1");
      yield* selectel.getServer("s1");
      force401 = true;
      return yield* selectel.getServer("s1");
    });

    const third = await run(program, Option.some(passwordCredentials), client);

    expect(Option.isSome(third)).toBe(true);
    expect(identityCalls).toBe(2); // начальная авторизация + повтор после 401
    expect(serverCalls).toBe(4); // 1-й, 2-й (кэш), 3-й (401) + повтор
  });

  it("createServer sends boot-from-volume with volume type, zone, metadata and base64 user_data", async () => {
    const requests: Array<{ method: string; path: string; body: unknown }> = [];

    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      const body = bodyOf(request);
      requests.push({ method: request.method, path: url.pathname, body });
      if (url.pathname === "/identity/v3/auth/tokens")
        return respondJson(
          request,
          200,
          { token: { expires_at: farFuture } },
          { "X-Subject-Token": "tok" },
        );
      if (url.pathname === "/compute/v2.1/servers" && request.method === "POST")
        return respondJson(request, 202, { server: { id: "srv-1" } });
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });

    const userData = "#cloud-config\nfoo: bar";
    const program = Effect.gen(function* () {
      const selectel = yield* Selectel;
      return yield* selectel.createServer({
        name: "cg-worker-1",
        flavorId: "flavor-1",
        imageId: "image-1",
        volumeGb: 100,
        volumeType: "universal2.ru-6a",
        zone: "ru-6a",
        networkId: "net-1",
        securityGroupId: "sg-1",
        userData,
        metadata: { "cg-managed": "install-1", "cg-server": "cg-worker-1" },
      });
    });

    const result = await run(
      program,
      Option.some(tokenCredentials("tok")),
      client,
    );
    expect(result).toEqual({ id: "srv-1" });

    const serverRequest = requests.find(
      (r) => r.path === "/compute/v2.1/servers" && r.method === "POST",
    );
    const body = serverRequest!.body as {
      server: {
        availability_zone: string;
        user_data: string;
        metadata: Record<string, string>;
        networks: Array<{ uuid: string }>;
        security_groups: Array<{ name: string }>;
        block_device_mapping_v2: Array<Record<string, unknown>>;
      };
    };
    expect(body.server.availability_zone).toBe("ru-6a");
    expect(body.server.user_data).toBe(
      Buffer.from(userData, "utf8").toString("base64"),
    );
    expect(body.server.metadata).toEqual({
      "cg-managed": "install-1",
      "cg-server": "cg-worker-1",
    });
    // Сеть — по uuid; группа безопасности — по id в поле `name` (Nova у Neutron-сетей ищет
    // группу и среди имён, и среди id), без отдельного Neutron-порта (см. комментарий в
    // Selectel.ts: предварительно созданный порт Nova не удаляет и не метит тегом).
    expect(body.server.networks).toEqual([{ uuid: "net-1" }]);
    expect(body.server.security_groups).toEqual([{ name: "sg-1" }]);
    expect(body.server.block_device_mapping_v2[0]).toEqual({
      boot_index: 0,
      uuid: "image-1",
      source_type: "image",
      destination_type: "volume",
      volume_size: 100,
      volume_type: "universal2.ru-6a",
      delete_on_termination: false,
    });

    expect(requests.some((r) => r.path === "/network/v2.0/ports")).toBe(false);
  });

  it("delete of missing server, volume or ip succeeds", async () => {
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname === "/identity/v3/auth/tokens")
        return respondJson(
          request,
          200,
          { token: { expires_at: farFuture } },
          { "X-Subject-Token": "tok" },
        );
      if (request.method === "DELETE") return respondText(request, 404, "");
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });

    const program = Effect.gen(function* () {
      const selectel = yield* Selectel;
      yield* selectel.deleteServer("missing-server");
      yield* selectel.deleteVolume("missing-volume");
      yield* selectel.deleteFloatingIp("missing-ip");
    });

    await expect(
      run(program, Option.some(tokenCredentials("tok")), client),
    ).resolves.toBeUndefined();
  });

  it("quota response maps to SelectelError kind quota", async () => {
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname === "/identity/v3/auth/tokens")
        return respondJson(
          request,
          200,
          { token: { expires_at: farFuture } },
          { "X-Subject-Token": "tok" },
        );
      if (
        url.pathname === "/network/v2.0/floatingips" &&
        request.method === "POST"
      )
        return respondText(
          request,
          403,
          "Quota exceeded for resources: ['floatingip']",
        );
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });

    const program = Effect.gen(function* () {
      const selectel = yield* Selectel;
      return yield* Effect.flip(
        selectel.createFloatingIp("ext-net", "install-1"),
      );
    });

    const error = await run(
      program,
      Option.some(tokenCredentials("tok")),
      client,
    );
    expect(error).toBeInstanceOf(SelectelError);
    expect((error as SelectelError).kind).toBe("quota");
  });

  it("createFloatingIp deletes the created floating ip when tagging fails", async () => {
    const requests: Array<{ method: string; path: string }> = [];

    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      requests.push({ method: request.method, path: url.pathname });
      if (url.pathname === "/identity/v3/auth/tokens")
        return respondJson(
          request,
          200,
          { token: { expires_at: farFuture } },
          { "X-Subject-Token": "tok" },
        );
      if (
        url.pathname === "/network/v2.0/floatingips" &&
        request.method === "POST"
      )
        return respondJson(request, 201, {
          floatingip: { id: "fip-1", floating_ip_address: "1.2.3.4" },
        });
      if (
        url.pathname ===
          "/network/v2.0/floatingips/fip-1/tags/cg-managed%3Dinstall-1" &&
        request.method === "PUT"
      )
        return respondText(request, 500, "tag service unavailable");
      if (
        url.pathname === "/network/v2.0/floatingips/fip-1" &&
        request.method === "DELETE"
      )
        return respondText(request, 204, "");
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });

    const program = Effect.gen(function* () {
      const selectel = yield* Selectel;
      return yield* Effect.flip(
        selectel.createFloatingIp("ext-net", "install-1"),
      );
    });

    const error = await run(
      program,
      Option.some(tokenCredentials("tok")),
      client,
    );
    expect(error).toBeInstanceOf(SelectelError);
    expect((error as SelectelError).status).toBe(500);
    // Созданный, но непомеченный (из-за ошибки PUT tags) IP лучшим усилием удалён — иначе он
    // платится, но невидим для очистки по тегу `cg-managed`.
    expect(
      requests.some(
        (r) =>
          r.method === "DELETE" && r.path === "/network/v2.0/floatingips/fip-1",
      ),
    ).toBe(true);
  });

  it("ensureInfra twice creates network, subnet, router, sg only once (второй вызов — только GET)", async () => {
    const tag = "install-1";
    const managedTag = `cg-managed=${tag}`;
    type Stored = { id: string; tags: string[] };
    const store: Record<string, Stored[]> = {
      networks: [],
      subnets: [],
      routers: [],
      "security-groups": [],
    };
    const singular: Record<string, string> = {
      networks: "network",
      subnets: "subnet",
      routers: "router",
      "security-groups": "security_group",
    };
    let nextId = 1;
    const requests: Array<{ method: string; path: string; search: string }> =
      [];

    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      const path = url.pathname;
      requests.push({ method: request.method, path, search: url.search });

      if (path === "/identity/v3/auth/tokens")
        return respondJson(
          request,
          200,
          { token: { expires_at: farFuture } },
          { "X-Subject-Token": "tok" },
        );

      if (
        path === "/network/v2.0/networks" &&
        url.searchParams.has("router:external")
      )
        return respondJson(request, 200, { networks: [{ id: "ext-net" }] });

      const resourceMatch =
        /^\/network\/v2\.0\/(networks|subnets|routers|security-groups)$/.exec(
          path,
        );
      if (resourceMatch !== null) {
        const resource = resourceMatch[1]!;
        if (request.method === "GET") {
          const tagFilter = url.searchParams.get("tags");
          const found = store[resource]!.filter((r) =>
            r.tags.includes(tagFilter ?? ""),
          );
          const key =
            resource === "security-groups" ? "security_groups" : resource;
          return respondJson(request, 200, {
            [key]: found.map((r) => ({ id: r.id })),
          });
        }
        if (request.method === "POST") {
          const id = `${resource}-${nextId++}`;
          store[resource]!.push({ id, tags: [] });
          return respondJson(request, 201, { [singular[resource]!]: { id } });
        }
      }

      const tagPutMatch =
        /^\/network\/v2\.0\/(networks|subnets|routers|security-groups)\/([^/]+)\/tags\/(.+)$/.exec(
          path,
        );
      if (tagPutMatch !== null && request.method === "PUT") {
        const [, resource, id, rawTag] = tagPutMatch as unknown as [
          string,
          string,
          string,
          string,
        ];
        store[resource]!.find((r) => r.id === id)?.tags.push(
          decodeURIComponent(rawTag),
        );
        return respondJson(request, 201, {});
      }

      if (
        /^\/network\/v2\.0\/routers\/[^/]+\/add_router_interface$/.test(path) &&
        request.method === "PUT"
      )
        return respondJson(request, 200, {});

      if (
        path === "/network/v2.0/security-group-rules" &&
        request.method === "POST"
      )
        return respondJson(request, 201, {});

      throw new Error(
        `unexpected request ${request.method} ${request.url}${request.method === "GET" ? "" : ""}`,
      );
    });

    const ensureOnce = () =>
      run(
        Effect.gen(function* () {
          const selectel = yield* Selectel;
          return yield* selectel.ensureInfra(tag);
        }),
        Option.some(tokenCredentials("tok")),
        client,
      );

    const first = await ensureOnce();
    expect(store.networks).toHaveLength(1);
    expect(store.subnets).toHaveLength(1);
    expect(store.routers).toHaveLength(1);
    expect(store["security-groups"]).toHaveLength(1);
    expect(store.networks![0]!.tags).toContain(managedTag);

    requests.length = 0;
    const second = await ensureOnce();

    expect(second).toEqual(first);
    expect(store.networks).toHaveLength(1);
    expect(store.subnets).toHaveLength(1);
    expect(store.routers).toHaveLength(1);
    expect(store["security-groups"]).toHaveLength(1);
    expect(requests.every((r) => r.method === "GET")).toBe(true);
    expect(requests.length).toBeGreaterThan(0);
  });

  it("no credentials → notConfigured without any request", async () => {
    let called = false;
    const client = HttpClient.make((request) => {
      called = true;
      throw new Error(`must not be called: ${request.method} ${request.url}`);
    });

    const program = Effect.gen(function* () {
      const selectel = yield* Selectel;
      return yield* Effect.flip(selectel.listServers());
    });

    const error = await run(program, Option.none(), client);
    expect(called).toBe(false);
    expect(error).toBeInstanceOf(SelectelError);
    expect((error as SelectelError).kind).toBe("notConfigured");
  });

  it("configured reflects whether credentials are set", async () => {
    const client = HttpClient.make((request) => {
      throw new Error(`must not be called: ${request.method} ${request.url}`);
    });
    const configured = Effect.map(Selectel, (s) => s.configured);
    expect(await run(configured, Option.none(), client)).toBe(false);
    expect(
      await run(configured, Option.some(tokenCredentials("tok")), client),
    ).toBe(true);
  });

  // Final review, Important 4: зависшее соединение не должно держать фибер облака.
  it("request without an answer fails as api error after 45 s", async () => {
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname === "/identity/v3/auth/tokens")
        return respondJson(
          request,
          201,
          { token: { expires_at: farFuture } },
          { "X-Subject-Token": "tok" },
        );
      return Effect.never;
    });

    const { early, error } = await Effect.runPromise(
      Effect.gen(function* () {
        const selectel = yield* Selectel;
        const fiber = yield* Effect.forkChild(
          Effect.flip(selectel.getServer("s1")),
        );
        yield* TestClock.adjust("44 seconds");
        const early = fiber.pollUnsafe();
        yield* TestClock.adjust("1 seconds");
        return { early, error: yield* Fiber.join(fiber) };
      }).pipe(
        Effect.scoped,
        Effect.provide(Selectel.layer(Option.some(passwordCredentials))),
        Effect.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Effect.provide(TestClock.layer()),
      ),
    );

    expect(early).toBeUndefined();
    expect(error).toBeInstanceOf(SelectelError);
    expect(error.kind).toBe("api");
    expect(error.message).toContain("45 с");
  });

  // Final review, Important 10: неверный пароль — не ходим в Keystone каждые 5 с.
  it("failed login backs off from 1 to 10 minutes before the next attempt", async () => {
    let identityCalls = 0;
    let loginOk = false;
    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      if (url.pathname === "/identity/v3/auth/tokens") {
        identityCalls += 1;
        return loginOk
          ? respondJson(
              request,
              201,
              { token: { expires_at: farFuture } },
              { "X-Subject-Token": "tok" },
            )
          : respondText(
              request,
              401,
              "The request you have made requires authentication.",
            );
      }
      if (url.pathname === "/compute/v2.1/servers/s1")
        return respondJson(request, 200, {
          server: { id: "s1", name: "s1", status: "ACTIVE" },
        });
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });

    const calls = await Effect.runPromise(
      Effect.gen(function* () {
        const selectel = yield* Selectel;
        const attempt = Effect.gen(function* () {
          const error = yield* Effect.flip(selectel.getServer("s1"));
          expect(error.kind).toBe("auth");
          return identityCalls;
        });
        const seen: Array<number> = [];
        seen.push(yield* attempt); // 1-я попытка входа
        seen.push(yield* attempt); // пауза 1 мин — без запроса
        yield* TestClock.adjust("59 seconds");
        seen.push(yield* attempt);
        yield* TestClock.adjust("1 seconds");
        seen.push(yield* attempt); // 2-я попытка, дальше пауза 2 мин
        yield* TestClock.adjust("119 seconds");
        seen.push(yield* attempt);
        yield* TestClock.adjust("1 seconds");
        seen.push(yield* attempt); // 3-я, дальше 4 мин
        yield* TestClock.adjust("4 minutes");
        seen.push(yield* attempt); // 4-я, дальше 8 мин
        yield* TestClock.adjust("8 minutes");
        seen.push(yield* attempt); // 5-я, дальше 10 мин (потолок)
        yield* TestClock.adjust("9 minutes");
        seen.push(yield* attempt);
        yield* TestClock.adjust("1 minutes");
        loginOk = true;
        // Пароль исправили: вход удался, пауза сброшена.
        expect(Option.isSome(yield* selectel.getServer("s1"))).toBe(true);
        seen.push(identityCalls);
        return seen;
      }).pipe(
        Effect.provide(Selectel.layer(Option.some(passwordCredentials))),
        Effect.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Effect.provide(TestClock.layer()),
      ),
    );

    expect(calls).toEqual([1, 1, 1, 2, 2, 3, 4, 5, 5, 6]);
  });

  it("consoleOutput posts os-getConsoleOutput and 404 returns empty", async () => {
    const requests: Array<{ method: string; path: string; body: unknown }> = [];

    const client = HttpClient.make((request) => {
      const url = new URL(request.url);
      const body = bodyOf(request);
      requests.push({ method: request.method, path: url.pathname, body });
      if (url.pathname === "/identity/v3/auth/tokens")
        return respondJson(
          request,
          200,
          { token: { expires_at: farFuture } },
          { "X-Subject-Token": "tok" },
        );
      if (url.pathname === "/compute/v2.1/servers/srv-1/action")
        return respondJson(request, 200, { output: "10:15:02 hello\n" });
      if (url.pathname === "/compute/v2.1/servers/srv-gone/action")
        return respondText(request, 404, "Not found");
      throw new Error(`unexpected request ${request.method} ${request.url}`);
    });

    const program = Effect.gen(function* () {
      const selectel = yield* Selectel;
      const output = yield* selectel.consoleOutput("srv-1");
      const missing = yield* selectel.consoleOutput("srv-gone");
      return { output, missing };
    });

    const result = await run(
      program,
      Option.some(tokenCredentials("tok")),
      client,
    );
    expect(result).toEqual({ output: "10:15:02 hello\n", missing: "" });

    const actionRequest = requests.find(
      (r) => r.path === "/compute/v2.1/servers/srv-1/action",
    );
    expect(actionRequest!.method).toBe("POST");
    expect(actionRequest!.body).toEqual({ "os-getConsoleOutput": {} });
  });
});
