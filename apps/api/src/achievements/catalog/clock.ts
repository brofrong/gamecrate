import type { Facts } from "../Facts";
import {
  DAY,
  dateOf,
  dayOf,
  dayStart,
  HOUR,
  MINUTE,
  msOfDay,
  overlapMs,
  weekday,
  weekOf,
} from "../localTime";
import {
  largest,
  msByDay,
  playedDays,
  playedSessions,
  sessionPlays,
  type SessionPlay,
  touches,
} from "../play";
import { count, hours, type Rule, when } from "../Rule";

const section = "clock" as const;

/** В какой-то из дней прошла минута игры между часами `from` и `to`. */
const minuteBetween = (
  { plays }: Facts,
  from: number,
  to: number,
  fits: (day: number) => boolean = () => true,
) =>
  when(
    playedDays(plays).some(
      (day) =>
        fits(day) &&
        touches(plays, day * DAY + from * HOUR, day * DAY + to * HOUR),
    ),
  );

const startedBetween = (
  { plays }: Facts,
  from: number,
  to: number,
  day?: number,
) =>
  when(
    playedSessions(plays).some(
      ({ start }) =>
        msOfDay(start) >= from * HOUR &&
        msOfDay(start) < to * HOUR &&
        (day === undefined || weekday(start) === day),
    ),
  );

/** Шесть утра после ночного начала; начали не ночью — `null`. */
const dawnOf = ({ start }: SessionPlay) => {
  const time = msOfDay(start);
  const midnight = dayOf(start) * DAY;
  if (time >= 22 * HOUR) return midnight + DAY + 6 * HOUR;
  return time < 3 * HOUR ? midnight + 6 * HOUR : null;
};

/** Самый длинный ряд дней подряд и ряд, который ещё не прервался. */
const dayStreaks = (days: ReadonlyArray<number>, today: number) => {
  let longest = 0;
  let run = 0;
  let previous: number | undefined;
  for (const day of days) {
    run = previous === day - 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  return {
    longest,
    current: previous !== undefined && previous >= today - 1 ? run : 0,
  };
};

const seasonOf = (day: number) =>
  Math.floor((dateOf(day * DAY).month % 12) / 3);

export const clock = {
  "night-shift": {
    section,
    name: "Ночная смена",
    how: "Играй после трёх ночи",
    rarity: "common",
    check: (facts) => minuteBetween(facts, 3, 5),
  },
  "early-bird": {
    section,
    name: "Жаворонок",
    how: "Начни игру между 5 и 7 утра",
    rarity: "rare",
    check: (facts) => startedBetween(facts, 5, 7),
  },
  sunrise: {
    section,
    name: "Встретил рассвет",
    how: "Начни ночью и доиграй до шести утра",
    rarity: "rare",
    check: ({ plays }) => {
      const dawns = new Map(
        sessionPlays(plays).map((session) => [
          session.sessionId,
          dawnOf(session),
        ]),
      );
      return when(
        plays.some(({ sessionId, start, end }) => {
          const dawn = dawns.get(sessionId) ?? null;
          return dawn !== null && start <= dawn && end >= dawn;
        }),
      );
    },
  },
  lunch: {
    section,
    name: "Обеденный перерыв",
    how: "Сыграй в будний день между 12 и 14",
    rarity: "common",
    check: (facts) =>
      minuteBetween(facts, 12, 14, (day) => weekday(day * DAY) <= 5),
  },
  cinderella: {
    section,
    name: "Золушка",
    how: "Выйди из игры ровно в полночь, плюс-минус 5 минут",
    rarity: "epic",
    secret: true,
    check: ({ plays, sessions }) => {
      const left = new Set(
        sessions
          .filter(
            ({ ended, stopRequested, quit }) =>
              ended && (stopRequested || quit),
          )
          .map(({ id }) => id),
      );
      return when(
        playedSessions(plays).some(
          ({ sessionId, end }) =>
            left.has(sessionId) &&
            // Сдвиг на пять минут переносит оба края окна в одни сутки.
            msOfDay(end + 5 * MINUTE) <= 10 * MINUTE,
        ),
      );
    },
  },
  leet: {
    section,
    name: "1337",
    how: "Будь в игре в 13:37",
    rarity: "rare",
    secret: true,
    check: ({ plays }) => {
      const minute = 13 * HOUR + 37 * MINUTE;
      return when(
        plays.some(({ start, end }) => {
          const from = dayOf(start) * DAY + minute;
          return overlapMs(start, end, from, from + MINUTE) > 0;
        }),
      );
    },
  },
  friday: {
    section,
    name: "Пятница, вечер",
    how: "Начни игру в пятницу после шести",
    rarity: "common",
    check: (facts) => startedBetween(facts, 18, 24, 5),
  },
  monday: {
    section,
    name: "День лёгкий",
    how: "Начни неделю с игры: в понедельник до полудня",
    rarity: "common",
    check: (facts) => startedBetween(facts, 5, 12, 1),
  },
  weekend: {
    section,
    name: "Выходные прошли не зря",
    how: "Наиграй 10 часов за выходные",
    rarity: "rare",
    check: ({ plays, now }) => {
      const weekends = new Map<number, number>();
      for (const [day, ms] of msByDay(plays)) {
        if (weekday(day * DAY) < 6) continue;
        const week = weekOf(day * DAY);
        weekends.set(week, (weekends.get(week) ?? 0) + ms);
      }
      return hours(
        largest(weekends.values()),
        10,
        weekends.get(weekOf(now)) ?? 0,
      );
    },
  },
  "seven-days": {
    section,
    name: "Семь из семи",
    how: "Играй семь дней подряд",
    rarity: "rare",
    check: ({ plays, now }) => {
      const { longest, current } = dayStreaks(playedDays(plays), dayOf(now));
      return count(longest, 7, current);
    },
  },
  "busy-month": {
    section,
    name: "Месяц в деле",
    how: "Играй в 20 разных дней за месяц",
    rarity: "epic",
    check: ({ plays, now }) => {
      const monthOf = (ms: number) => {
        const { year, month } = dateOf(ms);
        return year * 12 + month;
      };
      const months = new Map<number, number>();
      for (const day of playedDays(plays)) {
        const month = monthOf(day * DAY);
        months.set(month, (months.get(month) ?? 0) + 1);
      }
      return count(largest(months.values()), 20, months.get(monthOf(now)) ?? 0);
    },
  },
  anniversary: {
    section,
    name: "Годовщина",
    how: "Сыграй через год после регистрации",
    rarity: "epic",
    check: ({ plays, registeredAt }) => {
      const { year, month, day } = dateOf(registeredAt);
      const yearLater = dayOf(dayStart(year + 1, month, day));
      return when(playedDays(plays).some((played) => played >= yearLater));
    },
  },
  "friday-13": {
    section,
    name: "Пятница, 13-е",
    how: "Сыграй в пятницу тринадцатого",
    rarity: "rare",
    secret: true,
    check: ({ plays }) =>
      when(
        playedDays(plays).some(
          (day) => dateOf(day * DAY).day === 13 && weekday(day * DAY) === 5,
        ),
      ),
  },
  "leap-day": {
    section,
    name: "Лишний день",
    how: "Сыграй 29 февраля",
    rarity: "legendary",
    check: ({ plays }) =>
      when(
        playedDays(plays).some((day) => {
          const date = dateOf(day * DAY);
          return date.month === 2 && date.day === 29;
        }),
      ),
  },
  "four-seasons": {
    section,
    name: "Времена года",
    how: "Сыграй зимой, весной, летом и осенью",
    rarity: "epic",
    check: ({ plays }) =>
      count(new Set(playedDays(plays).map(seasonOf)).size, 4),
  },
} satisfies Record<string, Rule>;
