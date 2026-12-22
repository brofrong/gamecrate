import { describe, expect, it } from "bun:test";
import { antiCheatGames, Db } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as AntiCheatRepo from "../../src/antiCheat/AntiCheatRepo";
import { AntiCheatSync } from "../../src/antiCheat/AntiCheatSync";

const list = (steam: string) => [
  {
    name: "Game",
    status: "Denied",
    anticheats: ["Easy Anti-Cheat"],
    storeIds: { steam },
  },
];

/** Обновления по очереди с каждым ответом; в конце — результаты и строки таблицы. */
const refreshWith = (
  responses: ReadonlyArray<{ status: number; body: string }>,
) => {
  const queue = [...responses];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const next = queue.shift();
      return next === undefined
        ? Effect.die("no more responses")
        : Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(next.body, {
                status: next.status,
                headers: { "content-type": "text/plain; charset=utf-8" },
              }),
            ),
          );
    }),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const sync = yield* AntiCheatSync.make;
      const results = yield* Effect.forEach(responses, () => sync.refresh);
      const db = yield* Db;
      const rows = yield* db.select().from(antiCheatGames);
      const found = yield* AntiCheatRepo.antiCheatsOf("steam", "1172470");
      const other = yield* AntiCheatRepo.antiCheatsOf("epic", "1172470");
      return { results, ids: rows.map((row) => row.storeId), found, other };
    }).pipe(Effect.scoped, Effect.provide(http), Effect.provide(DbTest)),
  );
};

describe("AntiCheatSync.refresh", () => {
  it("новый список заменяет прежний", async () => {
    const result = await refreshWith([
      { status: 200, body: JSON.stringify(list("252490")) },
      { status: 200, body: JSON.stringify(list("1172470")) },
    ]);
    expect(result).toEqual({
      results: [true, true],
      ids: ["1172470"],
      found: ["Easy Anti-Cheat"],
      other: [],
    });
  });

  it("ошибка, битый и пустой ответ прежние строки не трогают", async () => {
    const result = await refreshWith([
      { status: 200, body: JSON.stringify(list("1172470")) },
      { status: 500, body: "" },
      { status: 200, body: "<html>" },
      { status: 200, body: "[]" },
    ]);
    expect(result.results).toEqual([true, false, false, false]);
    expect(result.ids).toEqual(["1172470"]);
  });
});
