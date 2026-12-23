// Игрок с играми и сессиями в тестовой базе. Времена — настоящие, как их пишет оркестратор.
import {
  Db,
  games,
  playSegments,
  sessions,
  sessionStateMarks,
  user,
  workers,
} from "@cg/db";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

export const START = new Date("2026-12-25T00:00:00Z");

export const seedUser = (id: string, steamId: string | null = null) =>
  Db.use((db) =>
    db.insert(user).values({
      id,
      name: "Игрок",
      email: `${id}@example.test`,
      steamId,
      createdAt: new Date("2026-10-26T10:00:00Z"),
    }),
  );

export const seedGames = (...appIds: ReadonlyArray<number>) =>
  Db.use((db) =>
    db
      .insert(games)
      .values(appIds.map((appId) => ({ appId, name: `Игра ${appId}` })))
      .onConflictDoNothing(),
  );

export const seedWorker = (id: string) =>
  Db.use((db) =>
    db
      .insert(workers)
      .values({ id, publicIp: "127.0.0.1", slots: 4 })
      .onConflictDoNothing(),
  );

type SessionRow = typeof sessions.$inferInsert;

/** Сессия, её отрезок игры и только те отметки состояний, что перечислены. */
export const seedSession = (
  row: Pick<SessionRow, "id" | "userId" | "appId"> & Partial<SessionRow>,
  options: {
    readonly play?: readonly [from: string, to: string];
    readonly marks?: ReadonlyArray<
      readonly [NonNullable<SessionRow["state"]>, string]
    >;
  } = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* seedGames(row.appId);
    yield* db.insert(sessions).values({ state: "ended", ...row });
    // Триггер уже поставил отметку временем базы — тесту нужны свои.
    yield* db
      .delete(sessionStateMarks)
      .where(eq(sessionStateMarks.sessionId, row.id));
    if (options.marks !== undefined && options.marks.length > 0)
      yield* db.insert(sessionStateMarks).values(
        options.marks.map(([state, at]) => ({
          sessionId: row.id,
          state,
          at: new Date(at),
        })),
      );
    if (options.play !== undefined)
      yield* db.insert(playSegments).values({
        sessionId: row.id,
        userId: row.userId,
        appId: row.appId,
        startedAt: new Date(options.play[0]),
        endedAt: new Date(options.play[1]),
        billable: true,
        open: false,
      });
  });
