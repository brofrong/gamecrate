import { HOUR, MINUTE, weekOf } from "../localTime";
import { largest, sessionPlays, sumBy, totalMs, weekMs } from "../play";
import { count, hours as hoursOf, type Rule, when } from "../Rule";
import type { Facts } from "../Facts";

const section = "hours" as const;

const total =
  (target: number) =>
  ({ plays }: Facts) =>
    hoursOf(totalMs(plays), target);

const inOneGame =
  (target: number) =>
  ({ plays }: Facts) =>
    hoursOf(largest(sumBy(plays, (play) => play.appId).values()), target);

export const hours = {
  h10: {
    section,
    name: "Разогрев",
    how: "Наиграй 10 часов",
    rarity: "common",
    check: total(10),
  },
  h50: {
    section,
    name: "Полтинник",
    how: "Наиграй 50 часов",
    rarity: "rare",
    check: total(50),
  },
  h100: {
    section,
    name: "Сотня",
    how: "Наиграй 100 часов",
    rarity: "epic",
    check: total(100),
  },
  h250: {
    section,
    name: "Квартирант",
    how: "Наиграй 250 часов",
    rarity: "epic",
    check: total(250),
  },
  h500: {
    section,
    name: "Свой человек",
    how: "Наиграй 500 часов",
    rarity: "legendary",
    check: total(500),
  },
  h1000: {
    section,
    name: "Восьмитысячник",
    how: "Наиграй 1000 часов",
    rarity: "legendary",
    check: total(1000),
  },
  marathon: {
    section,
    name: "Марафонец",
    how: "Играй 5 часов подряд, не выходя",
    rarity: "rare",
    available: ({ maxSessionMinutes }) =>
      maxSessionMinutes === null || maxSessionMinutes >= 300,
    check: ({ plays }) =>
      when(sessionPlays(plays).some((session) => session.ms >= 5 * HOUR)),
  },
  snack: {
    section,
    name: "Перекус",
    how: "Сыграй 10 раз короче получаса",
    rarity: "common",
    check: ({ plays, activeSessionId }) =>
      count(
        sessionPlays(plays).filter(
          ({ sessionId, ms }) =>
            sessionId !== activeSessionId && ms >= MINUTE && ms <= 30 * MINUTE,
        ).length,
        10,
      ),
  },
  "one-more-turn": {
    section,
    name: "Ещё один ход",
    how: "Просиди в стратегии больше 3 часов за раз",
    rarity: "rare",
    check: ({ plays, games }) =>
      when(
        sessionPlays(plays).some(
          ({ appId, ms }) =>
            ms > 3 * HOUR && games.get(appId)?.genres.includes("Стратегии"),
        ),
      ),
  },
  monogamy: {
    section,
    name: "Однолюб",
    how: "Проведи 50 часов в одной игре",
    rarity: "rare",
    check: inOneGame(50),
  },
  "second-job": {
    section,
    name: "Вторая работа",
    how: "Проведи 100 часов в одной игре",
    rarity: "epic",
    check: inOneGame(100),
  },
  flight: {
    section,
    name: "Перелёт",
    how: "Наиграй за неделю 8 часов: столько лететь от Москвы до Владивостока",
    rarity: "common",
    check: ({ plays, now }) => {
      const weeks = weekMs(plays);
      return hoursOf(largest(weeks.values()), 8, weeks.get(weekOf(now)) ?? 0);
    },
  },
  transsib: {
    section,
    name: "Транссиб",
    how: "Наиграй 146 часов: примерно столько едет поезд от Москвы до Владивостока",
    rarity: "epic",
    check: total(146),
  },
  "to-the-last-drop": {
    section,
    name: "До последней капли",
    how: "Потрать все свои часы до последней минуты",
    rarity: "rare",
    available: ({ minutesLeftMs }) => minutesLeftMs !== null,
    check: ({ plays, minutesLeftMs }) =>
      when(
        plays.length > 0 && minutesLeftMs !== null && minutesLeftMs < MINUTE,
      ),
  },
} satisfies Record<string, Rule>;
