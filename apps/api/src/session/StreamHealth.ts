import { Db, sessionGameFrames, sessions, sessionStreamPoints } from "@cg/db";
import {
  type GameFrames,
  STREAM_POINT_SECONDS,
  type StreamPoint,
} from "@cg/rpc";
import { and, desc, eq, gt } from "drizzle-orm";
import { Effect } from "effect";
import { isActive } from "./SessionRepo";

/** Кадры старше — игра уже не показывает их сейчас (закрылась, агент отвалился). */
const FRAMES_FRESH_MS = 3 * STREAM_POINT_SECONDS * 1000;

/**
 * Время точки — «сейчас» сервера минус возраст, поэтому у повтора пачки (ответ потерялся) оно
 * сдвинуто на разницу задержек. Ближе половины шага к последней сохранённой — та же точка.
 */
const SAME_POINT_MS = (STREAM_POINT_SECONDS * 1000) / 2;

/** `undefined` — нет такой активной сессии у пользователя; `null` — свежих кадров игры нет. */
export const record = (
  userId: string,
  sessionId: string,
  points: ReadonlyArray<StreamPoint>,
  now: Date,
): Effect.Effect<GameFrames | null | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [own] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isActive),
      );
    if (own === undefined) return undefined;

    if (points.length > 0) {
      const [last] = yield* db
        .select({ at: sessionStreamPoints.at })
        .from(sessionStreamPoints)
        .where(eq(sessionStreamPoints.sessionId, sessionId))
        .orderBy(desc(sessionStreamPoints.at))
        .limit(1);
      const after = last === undefined ? 0 : last.at.getTime() + SAME_POINT_MS;
      const rows = points
        .map(({ ageMs, ...measures }) => ({
          sessionId,
          at: new Date(now.getTime() - ageMs),
          ...measures,
        }))
        .filter((row) => row.at.getTime() > after);
      if (rows.length > 0)
        yield* db.insert(sessionStreamPoints).values(rows).onConflictDoNothing();
    }

    const [frames] = yield* db
      .select({
        fps: sessionGameFrames.fps,
        maxGapMs: sessionGameFrames.maxGapMs,
      })
      .from(sessionGameFrames)
      .where(
        and(
          eq(sessionGameFrames.sessionId, sessionId),
          gt(
            sessionGameFrames.at,
            new Date(now.getTime() - FRAMES_FRESH_MS),
          ),
        ),
      )
      .orderBy(desc(sessionGameFrames.at))
      .limit(1);
    return frames ?? null;
  }).pipe(Effect.orDie);
