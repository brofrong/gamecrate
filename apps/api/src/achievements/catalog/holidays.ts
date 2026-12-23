import type { Facts } from "../Facts";
import { DAY, dateOf, dayOf, dayStart, HOUR, overlapMs } from "../localTime";
import { largest, playedDays, touches } from "../play";
import { count, type Rule, when } from "../Rule";

const section = "holidays" as const;

const on =
  (month: number, day: number) =>
  ({ plays }: Facts) =>
    when(
      playedDays(plays).some((played) => {
        const date = dateOf(played * DAY);
        return date.month === month && date.day === day;
      }),
    );

const yearsOf = ({ plays }: Facts) => [
  ...new Set(
    plays.flatMap(({ start, end }) => [dateOf(start).year, dateOf(end).year]),
  ),
];

export const holidays = {
  chimes: {
    section,
    name: "Под куранты",
    how: "Встреть Новый год в игре",
    rarity: "epic",
    check: (facts) =>
      when(
        yearsOf(facts).some((year) => {
          const midnight = dayStart(year, 1, 1);
          return facts.plays.some(
            ({ start, end }) => start <= midnight && end >= midnight,
          );
        }),
      ),
  },
  olivier: {
    section,
    name: "Оливье",
    how: "Сыграй 1 января",
    rarity: "rare",
    check: on(1, 1),
  },
  holidays: {
    section,
    name: "Каникулы",
    how: "Сыграй в 5 разных дней с 1 по 8 января",
    rarity: "epic",
    check: ({ plays, now }) => {
      const years = new Map<number, number>();
      for (const day of playedDays(plays)) {
        const date = dateOf(day * DAY);
        if (date.month !== 1 || date.day > 8) continue;
        years.set(date.year, (years.get(date.year) ?? 0) + 1);
      }
      return count(
        largest(years.values()),
        5,
        years.get(dateOf(now).year) ?? 0,
      );
    },
  },
  "true-love": {
    section,
    name: "Настоящая любовь",
    how: "Проведи 14 февраля с нами",
    rarity: "rare",
    check: on(2, 14),
  },
  socks: {
    section,
    name: "Боевые носки",
    how: "Сыграй 23 февраля",
    rarity: "rare",
    check: on(2, 23),
  },
  tulip: {
    section,
    name: "Тюльпан",
    how: "Сыграй 8 марта",
    rarity: "rare",
    check: on(3, 8),
  },
  "april-fool": {
    section,
    name: "Не шутка",
    how: "Сыграй 1 апреля",
    rarity: "rare",
    secret: true,
    check: on(4, 1),
  },
  gagarin: {
    section,
    name: "Поехали!",
    how: "Сыграй в День космонавтики, 12 апреля",
    rarity: "rare",
    check: on(4, 12),
  },
  "may-4": {
    section,
    name: "Да пребудет с тобой пинг",
    how: "Сыграй 4 мая",
    rarity: "rare",
    check: on(5, 4),
  },
  "inner-child": {
    section,
    name: "Внутренний ребёнок",
    how: "Сыграй 1 июня",
    rarity: "rare",
    check: on(6, 1),
  },
  solstice: {
    section,
    name: "Самая короткая ночь",
    how: "Сыграй в ночь летнего солнцестояния",
    rarity: "epic",
    check: (facts) =>
      when(
        yearsOf(facts).some((year) =>
          touches(
            facts.plays,
            dayStart(year, 6, 21) + 22 * HOUR,
            dayStart(year, 6, 22) + 6 * HOUR,
          ),
        ),
      ),
  },
  "gamer-day": {
    section,
    name: "Наш день",
    how: "Сыграй в День геймера, 29 августа",
    rarity: "rare",
    check: on(8, 29),
  },
  "september-1": {
    section,
    name: "Первый звонок",
    how: "Сыграй 1 сентября",
    rarity: "rare",
    check: on(9, 1),
  },
  "day-256": {
    section,
    name: "256",
    how: "Сыграй в День программиста, 256-й день года",
    rarity: "epic",
    secret: true,
    check: ({ plays }) =>
      when(
        playedDays(plays).some(
          (day) => day === dayOf(dayStart(dateOf(day * DAY).year, 1, 1)) + 255,
        ),
      ),
  },
  pumpkin: {
    section,
    name: "Тыквенный час",
    how: "Устрой хоррор-марафон на Хэллоуин",
    rarity: "epic",
    check: (facts) =>
      when(
        yearsOf(facts).some((year) => {
          const from = dayStart(year, 10, 31) + 12 * HOUR;
          const to = dayStart(year, 11, 1) + 6 * HOUR;
          const ms = facts.plays
            .filter(({ appId }) => facts.horror.has(appId))
            .reduce(
              (sum, { start, end }) => sum + overlapMs(start, end, from, to),
              0,
            );
          return ms >= 3 * HOUR;
        }),
      ),
  },
  snowman: {
    section,
    name: "Первый снег",
    how: "Сыграй 1 декабря",
    rarity: "rare",
    check: on(12, 1),
  },
} satisfies Record<string, Rule>;
