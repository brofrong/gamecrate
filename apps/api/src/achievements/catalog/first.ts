import { dayOf } from "../localTime";
import { playedApps, playedDays, playedSessions, totalMs } from "../play";
import { count, hours, type Rule, when } from "../Rule";
import type { Facts } from "../Facts";

const section = "first" as const;
const WEEK_DAYS = 7;

const firstDay = ({ plays }: Facts) =>
  plays.length === 0
    ? null
    : dayOf(Math.min(...plays.map((play) => play.start)));

export const first = {
  "first-launch": {
    section,
    name: "Первый запуск",
    how: "Запусти первую игру в облаке",
    rarity: "common",
    check: ({ plays }) => when(playedSessions(plays).length > 0),
  },
  unboxing: {
    section,
    name: "Распаковка",
    how: "Проведи в игре первый час",
    rarity: "common",
    check: ({ plays }) => hours(totalMs(plays), 1),
  },
  "steam-link": {
    section,
    name: "Со своими вещами",
    how: "Привяжи Steam",
    rarity: "common",
    check: ({ steamLinked }) => when(steamLinked),
  },
  "epic-link": {
    section,
    name: "Второй дом",
    how: "Привяжи Epic Games",
    rarity: "common",
    available: ({ epicEnabled }) => epicEnabled,
    check: ({ epicLinked }) => when(epicLinked),
  },
  "both-stores": {
    section,
    name: "Оба кармана полны",
    how: "Сыграй и в игру из Steam, и в игру из Epic",
    rarity: "rare",
    available: ({ epicEnabled }) => epicEnabled,
    check: ({ plays, games }) => {
      const stores = new Set(
        [...playedApps(plays)].map((appId) => games.get(appId)?.store),
      );
      return when(stores.has("steam") && stores.has("epic"));
    },
  },
  tuner: {
    section,
    name: "Настройщик",
    how: "Подбери свои настройки картинки",
    rarity: "common",
    check: ({ tunedStream }) => when(tunedStream),
  },
  librarian: {
    section,
    name: "Библиотекарь",
    how: "Приведи с собой библиотеку из 100 игр",
    rarity: "rare",
    check: ({ librarySize }) => count(librarySize, 100),
  },
  sofa: {
    section,
    name: "С дивана",
    how: "Поиграй с геймпадом",
    rarity: "common",
    check: ({ playedWith }) => when(playedWith.has("gamepad")),
  },
  "desktop-app": {
    section,
    name: "Прописка",
    how: "Сыграй в приложении для компьютера, а не в браузере",
    rarity: "common",
    check: ({ playedWith }) => when(playedWith.has("app")),
  },
  settler: {
    section,
    name: "Новосёл",
    how: "Поиграй в три разных дня за первую неделю",
    rarity: "common",
    available: (facts) => {
      const start = firstDay(facts);
      return start === null || dayOf(facts.now) < start + WEEK_DAYS;
    },
    check: (facts) => {
      const start = firstDay(facts) ?? 0;
      return when(
        playedDays(facts.plays).filter((day) => day < start + WEEK_DAYS)
          .length >= 3,
      );
    },
  },
} satisfies Record<string, Rule>;
