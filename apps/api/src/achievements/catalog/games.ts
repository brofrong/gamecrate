import type { Facts, GameInfo, GameMark } from "../Facts";
import { dateOf, HOUR, MINUTE } from "../localTime";
import {
  largest,
  msByDay,
  playedApps,
  playedDays,
  playedSessions,
  sumBy,
} from "../play";
import { count, hours, type Rule, when } from "../Rule";

const section = "games" as const;

const differentGames =
  (target: number) =>
  ({ plays }: Facts) =>
    count(playedApps(plays).size, target);

/** Данные игр, в которые сыграли. */
const playedGames = ({ plays, games }: Facts) =>
  [...playedApps(plays)].flatMap((appId) => games.get(appId) ?? []);

const anyPlayed = (facts: Facts, fits: (game: GameInfo) => boolean) =>
  when(playedGames(facts).some(fits));

/** Steam отдаёт их в списке жанров. */
const NOT_GENRES: ReadonlySet<string> = new Set([
  "Ранний доступ",
  "Бесплатные",
]);

/**
 * Сколько жанров набрано разными играми. У одной игры бывает по шесть жанров, поэтому каждая
 * отвечает только за один: это наибольшее паросочетание «игра — жанр».
 */
const genresByGames = (list: ReadonlyArray<GameInfo>): number => {
  const takenBy = new Map<string, GameInfo>();
  const place = (game: GameInfo, tried: Set<string>): boolean =>
    game.genres.some((genre) => {
      if (NOT_GENRES.has(genre) || tried.has(genre)) return false;
      tried.add(genre);
      const other = takenBy.get(genre);
      if (other !== undefined && !place(other, tried)) return false;
      takenBy.set(genre, game);
      return true;
    });
  return list.filter((game) => place(game, new Set())).length;
};

const hoursInGenre =
  (genre: string, target: number) =>
  ({ plays, games }: Facts) =>
    hours(
      sumBy(
        plays.filter(({ appId }) => games.get(appId)?.genres.includes(genre)),
        () => genre,
      ).get(genre) ?? 0,
      target,
    );

/** Игры с отметкой, в которые после неё сыграли. */
const playedAfter = ({ plays }: Facts, marks: ReadonlyArray<GameMark>) => {
  const sessions = playedSessions(plays);
  return new Set(
    marks
      .filter((mark) =>
        sessions.some(
          ({ appId, end }) => appId === mark.appId && end >= mark.at,
        ),
      )
      .map(({ appId }) => appId),
  ).size;
};

const FRESH_DAYS = 7;

export const games = {
  taster: {
    section,
    name: "Дегустатор",
    how: "Запусти 5 разных игр",
    rarity: "common",
    check: differentGames(5),
  },
  collector: {
    section,
    name: "Коллекционер",
    how: "Запусти 25 разных игр",
    rarity: "rare",
    check: differentGames(25),
  },
  omnivore: {
    section,
    name: "Всеядный",
    how: "Запусти 50 разных игр",
    rarity: "epic",
    check: differentGames(50),
  },
  museum: {
    section,
    name: "Музей",
    how: "Запусти 100 разных игр",
    rarity: "legendary",
    check: differentGames(100),
  },
  "shelf-of-shame": {
    section,
    name: "Купил и забыл",
    how: "Запусти игру, в которую ни разу не играл",
    rarity: "common",
    check: (facts) => when(playedAfter(facts, facts.untouched) >= 1),
  },
  bulldozer: {
    section,
    name: "Разобрал завалы",
    how: "Запусти 10 игр, до которых не доходили руки",
    rarity: "epic",
    check: (facts) => count(playedAfter(facts, facts.untouched), 10),
  },
  "old-guard": {
    section,
    name: "Старая гвардия",
    how: "Сыграй в игру старше 20 лет",
    rarity: "rare",
    check: (facts) =>
      anyPlayed(
        facts,
        ({ release }) =>
          release !== null && release.year <= dateOf(facts.now).year - 20,
      ),
  },
  fresh: {
    section,
    name: "С пылу с жару",
    how: "Сыграй в игру в первую неделю после выхода",
    rarity: "rare",
    check: ({ plays, games: info }) =>
      when(
        [...playedApps(plays)].some((appId) => {
          const released = info.get(appId)?.release?.day ?? null;
          return (
            released !== null &&
            playedDays(plays.filter((play) => play.appId === appId)).some(
              (day) => day >= released && day < released + FRESH_DAYS,
            )
          );
        }),
      ),
  },
  palette: {
    section,
    name: "Палитра",
    how: "Поиграй в игры пяти разных жанров",
    rarity: "rare",
    check: (facts) => count(genresByGames(playedGames(facts)), 5),
  },
  pedal: {
    section,
    name: "Педаль в пол",
    how: "Проведи 10 часов в гонках",
    rarity: "rare",
    check: hoursInGenre("Гонки", 10),
  },
  d20: {
    section,
    name: "Критический успех",
    how: "Проведи 25 часов в ролевых играх",
    rarity: "rare",
    check: hoursInGenre("Ролевые игры", 25),
  },
  indie: {
    section,
    name: "Инди-душа",
    how: "Сыграй в 10 инди-игр",
    rarity: "rare",
    check: (facts) =>
      count(
        playedGames(facts).filter(({ genres }) => genres.includes("Инди"))
          .length,
        10,
      ),
  },
  simulator: {
    section,
    name: "Симулянт",
    how: "Проведи 10 часов в симуляторах",
    rarity: "rare",
    check: hoursInGenre("Симуляторы", 10),
  },
  "armchair-sport": {
    section,
    name: "Спортсмен с дивана",
    how: "Проведи 10 часов в спортивных играх",
    rarity: "rare",
    check: hoursInGenre("Спорт", 10),
  },
  "top-score": {
    section,
    name: "Высшая проба",
    how: "Сыграй в игру с оценкой критиков от 90",
    rarity: "rare",
    check: (facts) =>
      anyPlayed(facts, ({ metacritic }) => (metacritic ?? 0) >= 90),
  },
  "bad-taste": {
    section,
    name: "Спорный вкус",
    how: "Проведи 2 часа в игре с оценкой ниже 50",
    rarity: "epic",
    secret: true,
    check: ({ plays, games: info }) =>
      when(
        [...sumBy(plays, ({ appId }) => appId)].some(
          ([appId, ms]) =>
            ms >= 2 * HOUR && (info.get(appId)?.metacritic ?? 100) < 50,
        ),
      ),
  },
  fan: {
    section,
    name: "Фанат студии",
    how: "Сыграй в 3 игры одного разработчика",
    rarity: "rare",
    check: (facts) => {
      const byStudio = new Map<string, number>();
      for (const { developers } of playedGames(facts))
        for (const studio of new Set(developers))
          byStudio.set(studio, (byStudio.get(studio) ?? 0) + 1);
      return count(largest(byStudio.values()), 3);
    },
  },
  carousel: {
    section,
    name: "Карусель",
    how: "Запусти 5 разных игр за день",
    rarity: "rare",
    check: ({ plays }) => {
      const gamesByDay = new Map<number, number>();
      for (const appId of playedApps(plays))
        for (const [day, ms] of msByDay(
          plays.filter((play) => play.appId === appId),
        ))
          if (ms >= MINUTE) gamesByDay.set(day, (gamesByDay.get(day) ?? 0) + 1);
      return when(largest(gamesByDay.values()) >= 5);
    },
  },
  "old-friend": {
    section,
    name: "Здравствуй, старый друг",
    how: "Вернись в игру, которую не открывал полгода",
    rarity: "rare",
    check: (facts) => when(playedAfter(facts, facts.dormant) >= 1),
  },
  trendy: {
    section,
    name: "Как все",
    how: "Сыграй в игру из десятки «В тренде»",
    rarity: "common",
    check: (facts) => when(playedAfter(facts, facts.trending) >= 1),
  },
  pioneer: {
    section,
    name: "Первопроходец",
    how: "Запусти игру, которую до тебя здесь никто не запускал",
    rarity: "epic",
    check: ({ pioneer }) => when(pioneer),
  },
} satisfies Record<string, Rule>;
