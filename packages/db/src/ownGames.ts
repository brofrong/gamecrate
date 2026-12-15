// Каталог своих игр (сборок вне Steam): выдача appId и строка игры.
import { OWN_APP_ID_MIN } from "@cg/rpc";
import { eq, max } from "drizzle-orm";
import { Effect } from "effect";
import { Db } from "./Db";
import { games, ownGames } from "./schema";

export type OwnGameRow = {
  readonly appId: number;
  readonly slug: string;
  readonly version: string | null;
  readonly published: boolean;
  readonly deletingAt: Date | null;
};

/**
 * Следующий свободный appId своей игры. Считается по `games`, а не `own_games`: строка
 * `games` удалённой игры остаётся ради истории сессий, и её appId не выдаётся снова.
 */
export const nextOwnAppId = (): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select({ top: max(games.appId) }).from(games);
    return Math.max(row?.top ?? 0, OWN_APP_ID_MIN - 1) + 1;
  }).pipe(Effect.orDie);

export const ownGameOf = (
  appId: number,
): Effect.Effect<OwnGameRow | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        appId: ownGames.appId,
        slug: ownGames.slug,
        version: ownGames.version,
        published: ownGames.published,
        deletingAt: ownGames.deletingAt,
      })
      .from(ownGames)
      .where(eq(ownGames.appId, appId));
    return row;
  }).pipe(Effect.orDie);
