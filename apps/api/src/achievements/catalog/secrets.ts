import { MINUTE } from "../localTime";
import { playedSessions, sessionPlays } from "../play";
import { type Rule, when } from "../Rule";

const section = "secrets" as const;
const secret = true as const;

const inARow = 10;

export const secrets = {
  "cold-feet": {
    section,
    secret,
    name: "Передумал",
    how: "Отмени запуск три раза подряд",
    rarity: "rare",
    check: ({ plays, sessions }) => {
      const started = new Set(plays.map(({ sessionId }) => sessionId));
      const cancelled = sessions.map(
        ({ id, stopRequested }) => stopRequested && !started.has(id),
      );
      return when(
        cancelled.some(
          (yes, index) => yes && cancelled[index + 1] && cancelled[index + 2],
        ),
      );
    },
  },
  oops: {
    section,
    secret,
    name: "Упс",
    how: "Зайди в игру и выйди меньше чем через минуту",
    rarity: "common",
    check: ({ plays, sessions }) => {
      const short = new Set(
        sessionPlays(plays)
          .filter(({ ms }) => ms < MINUTE)
          .map(({ sessionId }) => sessionId),
      );
      return when(
        sessions.some(
          ({ id, ended, stopRequested, quit }) =>
            ended && (stopRequested || quit) && short.has(id),
        ),
      );
    },
  },
  asleep: {
    section,
    secret,
    name: "Уснул",
    how: "Дай игре закрыться, пока тебя нет",
    rarity: "common",
    check: ({ sessions }) => when(sessions.some(({ idledOut }) => idledOut)),
  },
  "answer-42": {
    section,
    secret,
    name: "Главный ответ",
    how: "Сыграй ровно 42 минуты",
    rarity: "epic",
    check: ({ plays, activeSessionId }) =>
      when(
        sessionPlays(plays).some(
          ({ sessionId, ms }) =>
            sessionId !== activeSessionId && Math.floor(ms / MINUTE) === 42,
        ),
      ),
  },
  fuse: {
    section,
    secret,
    name: "Сапёр",
    how: "Выйди из игры в последние 5 минут лимита",
    rarity: "epic",
    available: ({ minutesLeftMs, maxSessionMinutes }) =>
      minutesLeftMs !== null || maxSessionMinutes !== null,
    check: ({ plays, sessions }) => {
      const started = new Set(plays.map(({ sessionId }) => sessionId));
      return when(
        sessions.some(
          ({ id, ended, stopRequested, quit, limitLeftMs }) =>
            ended &&
            (stopRequested || quit) &&
            started.has(id) &&
            limitLeftMs !== null &&
            limitLeftMs >= 0 &&
            limitLeftMs <= 5 * MINUTE,
        ),
      );
    },
  },
  "deja-vu": {
    section,
    secret,
    name: "Дежавю",
    how: "Запусти одну и ту же игру 10 раз подряд",
    rarity: "rare",
    check: ({ plays }) => {
      const last = playedSessions(plays).slice(-inARow);
      return when(
        last.length === inARow &&
          new Set(last.map(({ appId }) => appId)).size === 1,
      );
    },
  },
  "off-and-on": {
    section,
    secret,
    name: "Выключить и включить",
    how: "Перезапусти игру три раза за полчаса",
    rarity: "common",
    check: ({ plays }) => {
      const sessions = sessionPlays(plays);
      return when(
        sessions.some(
          (first) =>
            sessions.filter(
              ({ appId, start }) =>
                appId === first.appId &&
                start >= first.start &&
                start <= first.start + 30 * MINUTE,
            ).length >= 4,
        ),
      );
    },
  },
  konami: {
    section,
    secret,
    name: "Вверх, вверх, вниз, вниз",
    how: "Введи тот самый код на сайте",
    rarity: "epic",
    check: ({ done }) => when(done.has("konami")),
  },
  knock: {
    section,
    secret,
    name: "Тук-тук",
    how: "Постучи по знаку в меню 10 раз",
    rarity: "rare",
    check: ({ done }) => when(done.has("knock")),
  },
  lost: {
    section,
    secret,
    name: "Не туда свернул",
    how: "Попади на несуществующую страницу",
    rarity: "rare",
    check: ({ done }) => when(done.has("lost")),
  },
  traveller: {
    section,
    secret,
    name: "В другом поясе",
    how: "Поиграй из двух часовых поясов",
    rarity: "epic",
    check: ({ zoneShifts }) => when(zoneShifts.size > 1),
  },
  "own-guest": {
    section,
    secret,
    name: "Сам себе гость",
    how: "Открой собственную ссылку для друзей",
    rarity: "rare",
    check: ({ done }) => when(done.has("own-link")),
  },
  "patch-reader": {
    section,
    secret,
    name: "Читал инструкцию",
    how: "Пройди обучение управлению до конца",
    rarity: "common",
    check: ({ done }) => when(done.has("tour")),
  },
} satisfies Record<string, Rule>;
