// StreamAccess: таблица токенов Selkies и POST /api/tokens главным ключом
// (задача 4). Фейковый Selkies — Bun.serve, как tunnelClient.test.ts/
// remoteConfig.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { StreamAccessEntry } from "@cg/rpc";
import { Effect, Redacted } from "effect";
import {
  postTokens,
  selkiesTokenTable,
  StreamAccessError,
} from "../src/StreamAccess";

describe("selkiesTokenTable", () => {
  it("ключи — значения токенов, mk_control булев", () => {
    const tokens: ReadonlyArray<StreamAccessEntry> = [
      {
        token: Redacted.make("tok-owner"),
        role: "controller",
        slot: 1,
        mkControl: true,
      },
      {
        token: Redacted.make("tok-guest"),
        role: "viewer",
        slot: null,
        mkControl: false,
      },
    ];
    expect(selkiesTokenTable(tokens)).toEqual({
      "tok-owner": {
        role: "controller",
        slot: 1,
        mk_control: true,
        kb_control: false,
      },
      "tok-guest": {
        role: "viewer",
        slot: null,
        mk_control: false,
        kb_control: false,
      },
    });
  });

  it("kbControl → kb_control; нет поля — kb_control false (задача 2 «общая клавиатура»)", () => {
    const tokens: ReadonlyArray<StreamAccessEntry> = [
      {
        token: Redacted.make("tok-with"),
        role: "controller",
        slot: 2,
        mkControl: false,
        kbControl: true,
      },
      {
        token: Redacted.make("tok-without"),
        role: "viewer",
        slot: null,
        mkControl: false,
      },
    ];
    expect(selkiesTokenTable(tokens)).toEqual({
      "tok-with": {
        role: "controller",
        slot: 2,
        mk_control: false,
        kb_control: true,
      },
      "tok-without": {
        role: "viewer",
        slot: null,
        mk_control: false,
        kb_control: false,
      },
    });
  });
});

describe("postTokens", () => {
  let server: ReturnType<typeof Bun.serve>;
  let url: string;
  let requests: Array<{
    readonly authorization: string | null;
    readonly body: unknown;
  }> = [];
  let status = 200;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        requests.push({
          authorization: request.headers.get("authorization"),
          body: await request.json(),
        });
        return new Response(status === 200 ? "ok" : "fail", { status });
      },
    });
    url = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => server.stop(true));

  it("шлёт Bearer ключа и JSON таблицы", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        requests = [];
        status = 200;
        const table = {
          "tok-1": {
            role: "controller" as const,
            slot: 1,
            mk_control: true,
            kb_control: false,
          },
        };
        yield* postTokens(url, "master-key", table);
        expect(requests).toEqual([
          { authorization: "Bearer master-key", body: table },
        ]);
      }),
    ));

  it("401 → StreamAccessError со status, в сообщении нет ключа", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        requests = [];
        status = 401;
        const table = {
          "tok-secret": {
            role: "viewer" as const,
            slot: null,
            mk_control: false,
            kb_control: false,
          },
        };
        const error = yield* Effect.flip(
          postTokens(url, "master-key-secret", table),
        );
        expect(error).toBeInstanceOf(StreamAccessError);
        expect(error.status).toBe(401);
        const text = JSON.stringify(error);
        expect(text).not.toContain("master-key-secret");
        expect(text).not.toContain("tok-secret");
      }),
    ));
});
