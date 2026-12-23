// Суммы и выборки поверх отрезков игрового времени; все времена — местные (`localTime.ts`).
import { DAY, dayOf, MINUTE, overlapMs, weekOf } from "./localTime";

export type Play = {
  readonly sessionId: string;
  readonly appId: number;
  readonly start: number;
  readonly end: number;
};

/** `ms` — игровое время сессии без пауз между отрезками. */
export type SessionPlay = Play & { readonly ms: number };

export const totalMs = (plays: ReadonlyArray<Play>): number =>
  plays.reduce((sum, play) => sum + (play.end - play.start), 0);

export const sessionPlays = (
  plays: ReadonlyArray<Play>,
): ReadonlyArray<SessionPlay> => {
  const bySession = new Map<string, SessionPlay>();
  for (const play of plays) {
    const known = bySession.get(play.sessionId);
    bySession.set(play.sessionId, {
      sessionId: play.sessionId,
      appId: play.appId,
      start: Math.min(known?.start ?? play.start, play.start),
      end: Math.max(known?.end ?? play.end, play.end),
      ms: (known?.ms ?? 0) + (play.end - play.start),
    });
  }
  return [...bySession.values()].toSorted((a, b) => a.start - b.start);
};

export const msByDay = (
  plays: ReadonlyArray<Play>,
): ReadonlyMap<number, number> => {
  const byDay = new Map<number, number>();
  for (const { start, end } of plays)
    for (let day = dayOf(start); day * DAY < end; day++)
      byDay.set(
        day,
        (byDay.get(day) ?? 0) +
          overlapMs(start, end, day * DAY, (day + 1) * DAY),
      );
  return byDay;
};

/** Дни, в которых набралась хотя бы минута, по возрастанию. */
export const playedDays = (plays: ReadonlyArray<Play>): ReadonlyArray<number> =>
  [...msByDay(plays)]
    .filter(([, ms]) => ms >= MINUTE)
    .map(([day]) => day)
    .toSorted((a, b) => a - b);

/** В окне `[from, to)` прошла хотя бы минута игры. */
export const touches = (
  plays: ReadonlyArray<Play>,
  from: number,
  to: number,
): boolean =>
  plays.reduce(
    (sum, { start, end }) => sum + overlapMs(start, end, from, to),
    0,
  ) >= MINUTE;

/** «Сыграл» — в сессии набралась хотя бы минута. */
export const playedSessions = (
  plays: ReadonlyArray<Play>,
): ReadonlyArray<SessionPlay> =>
  sessionPlays(plays).filter((session) => session.ms >= MINUTE);

export const playedApps = (plays: ReadonlyArray<Play>): ReadonlySet<number> =>
  new Set(playedSessions(plays).map((session) => session.appId));

/** Суммы по ключу отрезка: игре, сессии, неделе. */
export const sumBy = <K>(
  plays: ReadonlyArray<Play>,
  keyOf: (play: Play) => K,
): ReadonlyMap<K, number> => {
  const sums = new Map<K, number>();
  for (const play of plays) {
    const key = keyOf(play);
    sums.set(key, (sums.get(key) ?? 0) + (play.end - play.start));
  }
  return sums;
};

export const largest = (values: Iterable<number>): number =>
  Math.max(0, ...values);

/** Игровое время по неделям с понедельника; отрезок через полночь воскресенья делится. */
export const weekMs = (
  plays: ReadonlyArray<Play>,
): ReadonlyMap<number, number> => {
  const weeks = new Map<number, number>();
  for (const [day, ms] of msByDay(plays)) {
    const week = weekOf(day * DAY);
    weeks.set(week, (weeks.get(week) ?? 0) + ms);
  }
  return weeks;
};
