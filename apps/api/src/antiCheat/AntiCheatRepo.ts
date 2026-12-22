import { antiCheatGames, Db } from "@cg/db";
import { and, eq } from "drizzle-orm";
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

/** Пусто — игра не в списке. */
export const antiCheatsOf = (
  store: "steam" | "epic",
  storeId: string,
): Effect.Effect<ReadonlyArray<string>, never, Db> =>
  Db.use((db) =>
    db
      .select({ antiCheats: antiCheatGames.antiCheats })
      .from(antiCheatGames)
      .where(
        and(
          eq(antiCheatGames.store, store),
          eq(antiCheatGames.storeId, storeId),
        ),
      ),
  ).pipe(
    Effect.orDie,
    Effect.map((rows) => rows[0]?.antiCheats ?? []),
  );
