import { Db, games, playSegments } from "@cg/db";
import { isEgsAppId, type TimePeriod, type TimeSummary } from "@cg/rpc";
import { and, eq, gte, lt } from "drizzle-orm";
import { Effect } from "effect";
import * as EgsRepo from "../library/EgsRepo";
import * as LibraryRepo from "../library/LibraryRepo";
import { coverUrl } from "../library/LibraryService";
import * as OwnGamesRepo from "../library/OwnGamesRepo";

const minuteMillis = 60_000;

/** Клиент без часового пояса — Москва, UTC+3 без летнего времени. */
const defaultUtcOffsetMinutes = 180;

export type MonthRange = { readonly from: Date; readonly to: Date };

/** Полуоткрытый интервал `[from, to)`; `monthsBack: 1` — предыдущий месяц. */
export const monthRange = (
  { month, utcOffsetMinutes = defaultUtcOffsetMinutes }: TimePeriod,
  monthsBack = 0,
): MonthRange => {
  const [year, monthNumber] = month.split("-").map(Number);
  const startOf = (shift: number) =>
    new Date(
      Date.UTC(year ?? 0, (monthNumber ?? 1) - 1 - monthsBack + shift, 1) -
        utcOffsetMinutes * minuteMillis,
    );
  return { from: startOf(0), to: startOf(1) };
};

const minutesOf = (segment: {
  readonly startedAt: Date;
  readonly endedAt: Date;
}) =>
  Math.floor(
    (segment.endedAt.getTime() - segment.startedAt.getTime()) / minuteMillis,
  );

/** Отрезок целиком относится к месяцу, в котором начался. */
const closedSegments = (userId: string, { from, to }: MonthRange) =>
  Db.use((db) =>
    db
      .select({
        sessionId: playSegments.sessionId,
        appId: playSegments.appId,
        name: games.name,
        startedAt: playSegments.startedAt,
        endedAt: playSegments.endedAt,
      })
      .from(playSegments)
      .innerJoin(games, eq(playSegments.appId, games.appId))
      .where(
        and(
          eq(playSegments.userId, userId),
          eq(playSegments.billable, true),
          eq(playSegments.open, false),
          gte(playSegments.startedAt, from),
          lt(playSegments.startedAt, to),
        ),
      ),
  );

type Segment = Effect.Success<ReturnType<typeof closedSegments>>[number];

/** По убыванию минут, внутри — по названию. */
const minutesByGame = (segments: ReadonlyArray<Segment>) => {
  const byGame = new Map<
    number,
    { appId: number; name: string; minutes: number }
  >();
  for (const segment of segments) {
    const game = byGame.get(segment.appId) ?? {
      appId: segment.appId,
      name: segment.name,
      minutes: 0,
    };
    game.minutes += minutesOf(segment);
    byGame.set(segment.appId, game);
  }
  return [...byGame.values()].sort(
    (a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name),
  );
};

const sessionsOf = (segments: ReadonlyArray<Segment>) => {
  const bySession = new Map<string, Segment & { minutes: number }>();
  for (const segment of segments) {
    const known = bySession.get(segment.sessionId);
    bySession.set(segment.sessionId, {
      ...segment,
      startedAt:
        known !== undefined && known.startedAt < segment.startedAt
          ? known.startedAt
          : segment.startedAt,
      endedAt:
        known !== undefined && known.endedAt > segment.endedAt
          ? known.endedAt
          : segment.endedAt,
      minutes: (known?.minutes ?? 0) + minutesOf(segment),
    });
  }
  return [...bySession.values()].sort(
    (a, b) => b.startedAt.getTime() - a.startedAt.getTime(),
  );
};

/** Текущий месяц сравнивается с таким же по длине началом прошлого, а не со всем прошлым. */
const previousRange = (period: TimePeriod, now: Date): MonthRange => {
  const current = monthRange(period);
  const previous = monthRange(period, 1);
  if (now < current.from || now >= current.to) return previous;
  const sameMoment =
    previous.from.getTime() + (now.getTime() - current.from.getTime());
  return {
    from: previous.from,
    to: new Date(Math.min(sameMoment, previous.to.getTime())),
  };
};

/** Минуты округляются вниз по каждому отрезку до суммирования. */
export const monthSummary = (
  userId: string,
  period: TimePeriod,
  now: Date,
): Effect.Effect<TimeSummary, never, Db> =>
  Effect.gen(function* () {
    const [segments, previous] = yield* Effect.all([
      closedSegments(userId, monthRange(period)),
      closedSegments(userId, previousRange(period, now)),
    ]);
    const byGame = minutesByGame(segments);
    const [owned, published, egsCovers] = yield* Effect.all([
      LibraryRepo.ownedAppIds(userId),
      OwnGamesRepo.libraryOwnGames({ includeHidden: false }),
      EgsRepo.coversOf(
        byGame.map((game) => game.appId).filter((id) => isEgsAppId(id)),
      ),
    ]);
    const playable = new Set([
      ...owned,
      ...published.map((game) => game.appId),
    ]);
    const sessions = sessionsOf(segments);
    const total = (list: ReadonlyArray<Segment>) =>
      list.reduce((sum, segment) => sum + minutesOf(segment), 0);

    return {
      month: period.month,
      totalMinutes: total(segments),
      previousMinutes: total(previous),
      sessionCount: sessions.length,
      byGame: byGame.map((game) => ({
        ...game,
        coverUrl: isEgsAppId(game.appId)
          ? (egsCovers.get(game.appId) ?? "")
          : coverUrl(game.appId),
        playable: playable.has(game.appId),
      })),
      sessions: sessions.map((session) => ({
        sessionId: session.sessionId,
        appId: session.appId,
        name: session.name,
        startedAt: session.startedAt.toISOString(),
        endedAt: session.endedAt.toISOString(),
        minutes: session.minutes,
      })),
    };
  }).pipe(Effect.orDie);

/** Игры месяца, в которые играли хотя бы минуту, — по убыванию минут. */
export const playedGames = (userId: string, period: TimePeriod) =>
  closedSegments(userId, monthRange(period)).pipe(
    Effect.map((segments) =>
      minutesByGame(segments).filter((game) => game.minutes > 0),
    ),
    Effect.orDie,
  );
