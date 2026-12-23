import { antiCheatGames, Db } from "@cg/db";
import { and, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import type { BlockedGame } from "./blockedGames";

/** Одной транзакцией: страница игры не должна застать пустую таблицу. */
export const replaceAll = (
  blocked: ReadonlyArray<BlockedGame>,
): Effect.Effect<void, never, Db> =>
  Db.use((db) =>
    db.transaction((tx) =>
      Effect.gen(function* () {
        yield* tx.delete(antiCheatGames);
        if (blocked.length > 0)
          yield* tx.insert(antiCheatGames).values(
            blocked.map((game) => ({
              ...game,
              antiCheats: [...game.antiCheats],
            })),
          );
      }),
    ),
  ).pipe(Effect.orDie);

/** По `storeId`; игр не из списка в карте нет. */
export const antiCheatsByStoreId = (
  store: "steam" | "epic",
  storeIds: ReadonlyArray<string>,
): Effect.Effect<ReadonlyMap<string, ReadonlyArray<string>>, never, Db> =>
  storeIds.length === 0
    ? Effect.succeed(new Map())
    : Db.use((db) =>
        db
          .select({
            storeId: antiCheatGames.storeId,
            antiCheats: antiCheatGames.antiCheats,
          })
          .from(antiCheatGames)
          .where(
            and(
              eq(antiCheatGames.store, store),
              inArray(antiCheatGames.storeId, [...storeIds]),
            ),
          ),
      ).pipe(
        Effect.orDie,
        Effect.map(
          (rows) => new Map(rows.map((row) => [row.storeId, row.antiCheats])),
        ),
      );

/** Пусто — игра не в списке. */
export const antiCheatsOf = (
  store: "steam" | "epic",
  storeId: string,
): Effect.Effect<ReadonlyArray<string>, never, Db> =>
  antiCheatsByStoreId(store, [storeId]).pipe(
    Effect.map((found) => found.get(storeId) ?? []),
  );
