import { Db, type SteamLoginState, steamLogins } from "@cg/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Effect } from "effect";

/** Те же состояния, что в частичном индексе `steam_logins_active_user_idx`. */
const activeStates: ReadonlyArray<SteamLoginState> = [
  "pending",
  "waiting",
  "scanned",
];

export interface SteamLoginRow {
  readonly id: string;
  readonly state: SteamLoginState;
  readonly qrUrl: string | null;
  readonly error: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * Advisory-лок по `userId` первым делом: без него при READ COMMITTED два
 * параллельных `start` без активной строки оба пройдут пустой `UPDATE`, и
 * второй `INSERT` упадёт на `steam_logins_active_user_idx` (23505). С локом
 * второй после коммита первого видит его строку и отменяет её.
 */
export const start = (userId: string): Effect.Effect<string, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const id = crypto.randomUUID();
    yield* db.transaction((tx) =>
      Effect.gen(function* () {
        yield* tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${userId})::bigint)`,
        );
        yield* tx
          .update(steamLogins)
          .set({ state: "cancelled" })
          .where(
            and(
              eq(steamLogins.userId, userId),
              inArray(steamLogins.state, activeStates),
            ),
          );
        yield* tx.insert(steamLogins).values({ id, userId });
      }),
    );
    return id;
  }).pipe(Effect.orDie);

/** Чужая или отсутствующая — undefined. */
export const ownRow = (
  userId: string,
  attemptId: string,
): Effect.Effect<SteamLoginRow | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        id: steamLogins.id,
        state: steamLogins.state,
        qrUrl: steamLogins.qrUrl,
        error: steamLogins.error,
        createdAt: steamLogins.createdAt,
        updatedAt: steamLogins.updatedAt,
      })
      .from(steamLogins)
      .where(
        and(eq(steamLogins.id, attemptId), eq(steamLogins.userId, userId)),
      );
    return row;
  }).pipe(Effect.orDie);
