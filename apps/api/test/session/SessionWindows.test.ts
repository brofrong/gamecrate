// Вопрос об окнах уходит в relay оркестратора: адрес, секрет, разбор ответа.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { RELAY_SECRET_HEADER } from "@cg/rpc";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { AppConfig } from "../../src/config";
import { SessionWindows } from "../../src/session/SessionWindows";

const windows = [{ id: "42", title: "Игра", active: true }];

let server: ReturnType<typeof Bun.serve>;
let seen: Array<string> = [];
let reply: () => Response = () => Response.json(windows);

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      seen.push(
        `${request.method} ${url.pathname}${url.search} ${request.headers.get(RELAY_SECRET_HEADER)}`,
      );
      return reply();
    },
  });
});
afterAll(() => server.stop(true));

const run = <A, E>(effect: Effect.Effect<A, E, SessionWindows>) => {
  seen = [];
  return Effect.runPromise(
    effect.pipe(
      Effect.provide(
        SessionWindows.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(
            Layer.succeed(AppConfig, {
              orchestratorRelayUrl: `http://127.0.0.1:${server.port}`,
              relaySecret: Redacted.make("secret"),
            } as AppConfig["Service"]),
          ),
        ),
      ),
    ),
  );
};

describe("SessionWindows", () => {
  it("asks the relay for the list and for a switch", async () => {
    const result = await run(
      SessionWindows.use((service) =>
        Effect.all([service.ask("s1"), service.ask("s1", "42")]),
      ),
    );
    expect(result).toEqual([windows, windows]);
    expect(seen).toEqual([
      "GET /windows/s1 secret",
      "POST /windows/s1?focus=42 secret",
    ]);
  });

  it("any failure is WindowsUnavailable", async () => {
    for (const response of [
      () => new Response("Стрим недоступен", { status: 502 }),
      () => Response.json([{ id: "x" }]),
    ]) {
      reply = response;
      const error = await run(
        Effect.flip(SessionWindows.use((service) => service.ask("s1"))),
      );
      expect(error._tag).toBe("WindowsUnavailable");
    }
  });
});
