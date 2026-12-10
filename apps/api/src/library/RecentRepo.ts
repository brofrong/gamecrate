// Последние игры пользователя для блока «Недавние» на главной /app.
import { Db, games, loadEgsSettings, playSegments, sessions } from "@cg/db";
import { isEgsAppId, type RecentEntry } from "@cg/rpc";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import * as CloudRepo from "./CloudRepo";
import * as EgsRepo from "./EgsRepo";
import { coverUrl } from "./LibraryService";
import { shownToPlayers } from "./OwnGamesRepo";

/**
 * Сколько последних не-failed сессий сворачиваем до уникальных игр: с запасом
 * на повторные запуски одной игры подряд при `limit` около 3.
 */
const sessionWindow = 50;

const minutesBetween = (start: Date, end: Date) =>
  Math.floor((end.getTime() - start.getTime()) / 60_000);

/**
 * Минуты: вниз округляется общая сумма закрытых отрезков, не каждый отрезок.
 * Без закрытых отрезков — от начала сессии до её конца или до `now`.
 */
export const sessionDurationMinutes = (
  session: { readonly createdAt: Date; readonly endedAt: Date | null },
  closedSegments: ReadonlyArray<{
    readonly startedAt: Date;
    readonly endedAt: Date;
  }>,
  now: Date,
): number => {
  if (closedSegments.length === 0)
    return minutesBetween(session.createdAt, session.endedAt ?? now);
  const totalMillis = closedSegments.reduce(
    (sum, segment) =>
      sum + (segment.endedAt.getTime() - segment.startedAt.getTime()),
    0,
  );
  return Math.floor(totalMillis / 60_000);
};

export const recentGames = (
  userId: string,
  limit = 3,
): Effect.Effect<ReadonlyArray<RecentEntry>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const egsSettings = yield* loadEgsSettings;

    const recentSessions = yield* db
      .select({
        id: sessions.id,
        appId: sessions.appId,
        createdAt: sessions.createdAt,
        endedAt: sessions.endedAt,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          ne(sessions.state, "failed"),
          shownToPlayers(sessions.appId, egsSettings.enabled),
        ),
      )
      .orderBy(desc(sessions.createdAt))
      .limit(sessionWindow);

    // Сессии отсортированы новые первыми: первое попадание appId — его самая свежая сессия.
    const latest: Array<(typeof recentSessions)[number]> = [];
    const seenAppIds = new Set<number>();
    for (const session of recentSessions) {
      if (seenAppIds.has(session.appId)) continue;
      seenAppIds.add(session.appId);
      latest.push(session);
      if (latest.length === limit) break;
    }

    if (latest.length === 0) return [];

    const appIds = latest.map((session) => session.appId);
    const sessionIds = latest.map((session) => session.id);

    const [gameRows, segmentRows, cloudStatuses, egsCovers, now] =
      yield* Effect.all([
        db
          .select({ appId: games.appId, name: games.name })
          .from(games)
          .where(inArray(games.appId, appIds)),
        db
          .select({
            sessionId: playSegments.sessionId,
            startedAt: playSegments.startedAt,
            endedAt: playSegments.endedAt,
          })
          .from(playSegments)
          .where(
            and(
              inArray(playSegments.sessionId, sessionIds),
              eq(playSegments.open, false),
            ),
          ),
        CloudRepo.cloudStatuses(appIds),
        EgsRepo.coversOf(appIds.filter(isEgsAppId)),
        DateTime.nowAsDate,
      ]);

    const nameByAppId = new Map(gameRows.map((row) => [row.appId, row.name]));
    const segmentsBySession = new Map<
      string,
      Array<{ startedAt: Date; endedAt: Date }>
    >();
    for (const segment of segmentRows) {
      const list = segmentsBySession.get(segment.sessionId) ?? [];
      list.push({ startedAt: segment.startedAt, endedAt: segment.endedAt });
      segmentsBySession.set(segment.sessionId, list);
    }

    return latest.map((session) => ({
      appId: session.appId,
      name: nameByAppId.get(session.appId) ?? "",
      // `coverUrl` ведёт на Steam CDN — для appId EGS там гарантированный 404.
      coverUrl: isEgsAppId(session.appId)
        ? (egsCovers.get(session.appId) ?? "")
        : coverUrl(session.appId),
      cloud: CloudRepo.cloudStatusOf(cloudStatuses, session.appId),
      lastPlayedAt: (session.endedAt ?? session.createdAt).toISOString(),
      lastDurationMinutes: sessionDurationMinutes(
        session,
        segmentsBySession.get(session.id) ?? [],
        now,
      ),
    }));
  }).pipe(Effect.orDie);
