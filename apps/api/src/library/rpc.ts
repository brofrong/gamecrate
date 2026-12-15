import type { Db } from "@cg/db";
import { CurrentUser, LibraryRpcs } from "@cg/rpc";
import { DateTime, Effect, FiberSet } from "effect";
import type { ProtonDb } from "../steam/ProtonDb";
import * as EgsRepo from "./EgsRepo";
import { gameView } from "./GameService";
import {
  libraryView,
  needsInitialSync,
  refreshUserTiers,
  syncLibrary,
} from "./LibraryService";
import { recentGames } from "./RecentRepo";
import { trending } from "./TrendingRepo";

export const LibraryRpcHandlers = LibraryRpcs.toLayer(
  Effect.gen(function* () {
    // Фоновые задачи живут в scope слоя (весь срок работы сервера), а не запроса:
    // ответ RPC их не ждёт, при остановке сервера они прерываются.
    const runFork = yield* FiberSet.makeRuntime<Db | ProtonDb>();

    const sync = (userId: string, steamId: string) =>
      syncLibrary(userId, steamId).pipe(
        Effect.tap((result) =>
          result === "Synced"
            ? Effect.sync(() => runFork(refreshUserTiers(userId)))
            : Effect.void,
        ),
      );

    return LibraryRpcs.of({
      // Steam ходим только при первом обращении; недоступен — отдаём то, что в БД.
      // Epic здесь не синхронизируется: только запрос фоновому циклу оркестратора.
      "library.list": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          if (current.steamId !== null && (yield* needsInitialSync(current.id)))
            yield* sync(current.id, current.steamId).pipe(
              Effect.catchTag("SteamUnavailable", (error) =>
                Effect.logWarning("Initial Steam library sync failed", {
                  userId: current.id,
                  reason: error.reason,
                }),
              ),
            );
          const now = yield* DateTime.nowAsDate;
          yield* EgsRepo.requestSyncIfStale(current.id, now);
          return yield* libraryView(current.id, current.role);
        }),
      // Steam недоступен — `SteamUnavailable`, сохранённая библиотека не меняется.
      "library.refresh": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          if (current.steamId !== null)
            yield* sync(current.id, current.steamId);
          return yield* libraryView(current.id, current.role);
        }),
      "library.recent": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          return yield* recentGames(current.id);
        }),
      "library.trending": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          return yield* trending(current.id, new Date());
        }),
      "library.game": ({ appId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const now = yield* DateTime.nowAsDate;
          return yield* gameView(
            current.id,
            current.role,
            current.steamId,
            appId,
            now,
          );
        }),
    });
  }),
);
