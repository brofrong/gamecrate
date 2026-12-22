// Раз в сутки переносит список AreWeAntiCheatYet в базу. Не скачался — остаются прежние строки.
import type { Db } from "@cg/db";
import { Cause, Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as AntiCheatRepo from "./AntiCheatRepo";
import { AntiCheatEntries, blockedGames } from "./blockedGames";

const LIST_URL =
  "https://raw.githubusercontent.com/AreWeAntiCheatYet/AreWeAntiCheatYet/master/games.json";

class EmptyList extends Schema.TaggedError<EmptyList>()("EmptyList", {}) {}

export class AntiCheatSync extends Context.Service<
  AntiCheatSync,
  {
    /** Один проход; `false` — список не получен, строки не тронуты. */
    readonly refresh: Effect.Effect<boolean>;
  }
>()("@cg/api/AntiCheatSync") {
  static readonly make = Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const context = yield* Effect.context<Db>();
    const refresh = client.get(LIST_URL).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      // raw.githubusercontent отдаёт `text/plain`; тело — JSON.
      Effect.flatMap(HttpClientResponse.schemaBodyJson(AntiCheatEntries)),
      Effect.timeout("30 seconds"),
      Effect.map(blockedGames),
      // Пустой список — поломка источника, а не «все античиты починили».
      Effect.filterOrFail(
        (blocked) => blocked.length > 0,
        () => new EmptyList(),
      ),
      Effect.tap(AntiCheatRepo.replaceAll),
      Effect.as(true),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "Anti-cheat list refresh failed",
              Cause.pretty(cause),
            ).pipe(Effect.as(false)),
      ),
      Effect.provide(context),
    );
    return AntiCheatSync.of({ refresh });
  });

  static readonly layer: Layer.Layer<
    AntiCheatSync,
    never,
    Db | HttpClient.HttpClient
  > = Layer.effect(
    AntiCheatSync,
    Effect.gen(function* () {
      const sync = yield* AntiCheatSync.make;
      yield* sync.refresh.pipe(
        Effect.flatMap((done) => Effect.sleep(done ? "24 hours" : "1 hour")),
        Effect.forever,
        Effect.forkScoped,
      );
      return sync;
    }),
  );
}
