import { type SQL, sql } from "drizzle-orm";
import { Duration, Effect } from "effect";
import { Db } from "./Db";

/** Час игры — 720 строк в каждой таблице; жалобу на лаги разбирают в первые недели. */
export const STREAM_HEALTH_RETENTION = Duration.days(30);

/** Строки считает БД: `returning` в JS раздул бы память оркестратора (`mem_limit: 256m`). */
const deleteCounted = (statement: SQL) =>
  Effect.gen(function* () {
    const db = yield* Db;
    // Тип результата — как в `deleteInBatches` (`logs.ts`).
    const result = (yield* db.execute<{ readonly count: number }>(
      sql`with d as (${statement} returning 1) select count(*)::int as count from d`,
    )) as unknown as {
      readonly rows: ReadonlyArray<{ readonly count: number }>;
    };
    return result.rows[0]?.count ?? 0;
  });

/** Возвращает число удалённых строк. */
export const pruneStreamHealth = (
  now: Date,
): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const boundary = new Date(
      now.getTime() - Duration.toMillis(STREAM_HEALTH_RETENTION),
    ).toISOString();
    const points = yield* deleteCounted(
      sql`delete from session_stream_points where at < ${boundary}::timestamptz`,
    );
    const frames = yield* deleteCounted(
      sql`delete from session_game_frames where at < ${boundary}::timestamptz`,
    );
    return points + frames;
  }).pipe(Effect.orDie);
