// Открытые данные Steam: редкость достижений и метка «хоррор», с кэшем на сутки.
import { describe, expect, it } from "bun:test";
import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HttpClient, HttpClientResponse } from "effect/http";
import { SteamOpenData } from "../../src/steam/SteamOpenData";

type Reply = { status?: number; body: unknown } | "hang";

const calls: Array<{ url: string; params: string }> = [];

const withSteam = <A>(
  reply: () => Reply,
  use: (data: SteamOpenData["Service"]) => Effect.Effect<A>,
) => {
  calls.length = 0;
  return Effect.runPromise(
    SteamOpenData.use(use).pipe(
      Effect.provide(SteamOpenData.layer),
      Effect.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request, url) => {
            calls.push({ url: request.url, params: url.search });
            const answer = reply();
            if (answer === "hang") return Effect.never;
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  typeof answer.body === "string"
                    ? answer.body
                    : JSON.stringify(answer.body),
                  { status: answer.status ?? 200 },
                ),
              ),
            );
          }),
        ),
      ),
      Effect.provide(TestClock.layer()),
    ),
  );
};

const percentages = (...achievements: ReadonlyArray<unknown>) => ({
  body: { achievementpercentages: { achievements } },
});

const tags = (...tagids: ReadonlyArray<number>) => ({
  body: { response: { store_items: [{ appid: 7, success: 1, tagids }] } },
});

describe("SteamOpenData.rarities", () => {
  it("проценты приходят и строкой, и числом", async () => {
    const rarities = await withSteam(
      () =>
        percentages(
          { name: "A", percent: "62.4" },
          { name: "B", percent: 0.9 },
        ),
      (data) => data.rarities(7),
    );
    expect([...(rarities ?? [])]).toEqual([
      ["A", 62.4],
      ["B", 0.9],
    ]);
    expect(calls[0]?.params).toBe("?gameid=7");
  });

  it("403, чужой ответ и «все нули» — null", async () => {
    for (const reply of [
      { status: 403, body: "{}" },
      { body: "<html>" },
      percentages({ name: "A", percent: "0.0" }, { name: "B", percent: 0 }),
      percentages(),
    ])
      expect(
        await withSteam(
          () => reply,
          (data) => data.rarities(7),
        ),
      ).toBeNull();
  });

  it("зависший Steam — null", async () => {
    const rarities = await withSteam(
      () => "hang",
      (data) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(data.rarities(7));
          yield* TestClock.adjust("5 seconds");
          return yield* Fiber.join(fiber);
        }),
    );
    expect(rarities).toBeNull();
  });

  it("ответ помнит сутки, молчание — пять минут", async () => {
    let down = true;
    const counts = await withSteam(
      () =>
        down
          ? { status: 500, body: "" }
          : percentages({ name: "A", percent: "5" }),
      (data) =>
        Effect.gen(function* () {
          const seen: Array<number> = [];
          const ask = data
            .rarities(7)
            .pipe(Effect.tap(() => Effect.sync(() => seen.push(calls.length))));
          yield* ask;
          down = false;
          yield* TestClock.adjust("4 minutes");
          yield* ask;
          yield* TestClock.adjust("1 minute");
          yield* ask;
          yield* TestClock.adjust("23 hours");
          yield* ask;
          yield* TestClock.adjust("2 hours");
          yield* ask;
          yield* data.rarities(8);
          seen.push(calls.length);
          return seen;
        }),
    );
    expect(counts).toEqual([1, 1, 2, 2, 3, 4]);
  });
});

describe("SteamOpenData.isHorror", () => {
  it("метка «Хоррор» среди главных; регион — США", async () => {
    expect(
      await withSteam(
        () => tags(19, 1667),
        (data) => data.isHorror(7),
      ),
    ).toBe(true);
    const params = decodeURIComponent(calls[0]?.params ?? "");
    expect(params).toContain('"country_code":"US"');
    expect(params).toContain('"include_tag_count":10');
    expect(params).toContain('"appid":7');
    expect(
      await withSteam(
        () => tags(19),
        (data) => data.isHorror(7),
      ),
    ).toBe(false);
  });

  it("карточка без меток и сбой — null", async () => {
    for (const reply of [
      { body: { response: {} } },
      { body: { response: { store_items: [{ appid: 7, success: 15 }] } } },
      { status: 500, body: "" },
    ])
      expect(
        await withSteam(
          () => reply,
          (data) => data.isHorror(7),
        ),
      ).toBeNull();
  });
});
