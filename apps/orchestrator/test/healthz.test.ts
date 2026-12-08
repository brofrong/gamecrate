import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { BunHttpServer } from "@effect/platform-bun";
import { Effect, Layer, Logger, ManagedRuntime } from "effect";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import { HealthRoute } from "../src/http";

// Healthcheck Docker стучится в /healthz каждые несколько секунд: строка
// «Sent HTTP response» на каждый — сотни строк в день в центральных логах.
// Остальные маршруты логгер ответов по-прежнему пишет.
const messages: Array<string> = [];
const capture = Logger.make(({ message }) => {
  messages.push(String(Array.isArray(message) ? message[0] : message));
});

const Other = HttpRouter.add("GET", "/other", HttpServerResponse.text("x"));

const TestServer = HttpRouter.serve(Layer.mergeAll(HealthRoute, Other), {
  disableListenLog: true,
}).pipe(
  Layer.provideMerge(BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 })),
  Layer.provide(Logger.layer([capture])),
);

let runtime: ManagedRuntime.ManagedRuntime<HttpServer.HttpServer, unknown>;
let port = 0;

beforeAll(async () => {
  runtime = ManagedRuntime.make(TestServer);
  const address = await runtime.runPromise(
    HttpServer.HttpServer.useSync((server) => server.address),
  );
  if (!("port" in address)) throw new Error("expected a TCP address");
  port = address.port;
});
afterAll(() => runtime.dispose());

const sentLines = () =>
  messages.filter((m) => m === "Sent HTTP response").length;

describe("healthz logging", () => {
  it("GET /healthz answers ok without a response log line", async () => {
    const before = sentLines();
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(await response.text()).toBe("ok");
    await Effect.runPromise(Effect.sleep("20 millis"));
    expect(sentLines()).toBe(before);
  });

  it("other routes still log the response", async () => {
    const before = sentLines();
    await (await fetch(`http://127.0.0.1:${port}/other`)).text();
    await Effect.runPromise(Effect.sleep("20 millis"));
    expect(sentLines()).toBe(before + 1);
  });
});
