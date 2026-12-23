// Расчёты дневника из `TimeSummary`. Сервер режет месяц по часовому поясу браузера
// (`monthUtcOffset`), поэтому число месяца однозначно определяет день.
import type { PlayerPlan, TimeSummary } from "@cg/rpc";
import { currentMonth, formatMinutes } from "@/shared/lib/formatTime";
import { pluralize } from "@/shared/lib/plural";

type Session = TimeSummary["sessions"][number];
type Game = TimeSummary["byGame"][number];

export type Visit = {
  readonly key: string;
  readonly appId: number;
  readonly name: string;
  readonly day: number;
  readonly startedAt: Date;
  readonly endedAt: Date;
  readonly minutes: number;
  /** Сколько запусков подряд склеено в одну строку. */
  readonly launches: number;
};

export type Diary = {
  /** Сессии от минуты, новые — первыми. */
  readonly sessions: ReadonlyArray<Session>;
  /** Запуски короче минуты: в ленте и счётчиках их нет. */
  readonly shortLaunches: number;
  readonly visits: ReadonlyArray<Visit>;
  readonly minutesByDay: ReadonlyMap<number, number>;
  readonly games: ReadonlyArray<Game>;
};

/** Перезапуск той же игры через столько минут — всё ещё тот же заход. */
const SAME_VISIT_GAP_MS = 30 * 60_000;

const toVisits = (sessions: ReadonlyArray<Session>): ReadonlyArray<Visit> => {
  const visits: Visit[] = [];
  for (const session of [...sessions].reverse()) {
    const startedAt = new Date(session.startedAt);
    const endedAt = new Date(session.endedAt);
    const day = startedAt.getDate();
    const last = visits.at(-1);
    if (
      last !== undefined &&
      last.appId === session.appId &&
      last.day === day &&
      startedAt.getTime() - last.endedAt.getTime() <= SAME_VISIT_GAP_MS
    ) {
      visits[visits.length - 1] = {
        ...last,
        endedAt,
        minutes: last.minutes + session.minutes,
        launches: last.launches + 1,
      };
      continue;
    }
    visits.push({
      key: session.sessionId,
      appId: session.appId,
      name: session.name,
      day,
      startedAt,
      endedAt,
      minutes: session.minutes,
      launches: 1,
    });
  }
  return visits.reverse();
};

export const toDiary = (summary: TimeSummary): Diary => {
  const sessions = summary.sessions.filter((session) => session.minutes > 0);
  const visits = toVisits(sessions);
  const minutesByDay = new Map<number, number>();
  for (const visit of visits)
    minutesByDay.set(
      visit.day,
      (minutesByDay.get(visit.day) ?? 0) + visit.minutes,
    );
  return {
    sessions,
    shortLaunches: summary.sessions.length - sessions.length,
    visits,
    minutesByDay,
    games: summary.byGame.filter((game) => game.minutes > 0),
  };
};

const MONTHS_IN = [
  "январе",
  "феврале",
  "марте",
  "апреле",
  "мае",
  "июне",
  "июле",
  "августе",
  "сентябре",
  "октябре",
  "ноябре",
  "декабре",
] as const;

export const activityText = (diary: Diary): string => {
  const days = diary.minutesByDay.size;
  const count = diary.sessions.length;
  return `${days} ${pluralize(days, "день", "дня", "дней")} с игрой · ${count} ${pluralize(count, "сессия", "сессии", "сессий")}`;
};

export type Comparison = {
  readonly trend: "up" | "down" | "same";
  readonly text: string;
};

/** Разница меньше этой — «почти столько же»: минуты туда-сюда ни о чём не говорят. */
const NOTICEABLE_MINUTES = 10;

/** `null` — в прошлом месяце не играл, сравнивать не с чем. */
export const comparison = (
  summary: TimeSummary,
  now: Date,
): Comparison | null => {
  if (summary.previousMinutes === 0) return null;
  const monthNumber = Number(summary.month.split("-")[1]);
  const previousMonth = MONTHS_IN[(monthNumber + 10) % 12];
  const since =
    summary.month === currentMonth(now)
      ? `к этому дню в ${previousMonth}`
      : `в ${previousMonth}`;
  const diff = summary.totalMinutes - summary.previousMinutes;
  if (Math.abs(diff) < NOTICEABLE_MINUTES)
    return { trend: "same", text: `почти столько же, сколько ${since}` };
  return {
    trend: diff > 0 ? "up" : "down",
    text: `на ${formatMinutes(Math.abs(diff))} ${diff > 0 ? "больше" : "меньше"}, чем ${since}`,
  };
};

/** Недели с понедельника; `null` — клетка соседнего месяца. */
export const calendarWeeks = (
  month: string,
): ReadonlyArray<ReadonlyArray<number | null>> => {
  const [year = 0, monthNumber = 1] = month.split("-").map(Number);
  const length = new Date(year, monthNumber, 0).getDate();
  const before = (new Date(year, monthNumber - 1, 1).getDay() + 6) % 7;
  const cells = [
    ...Array.from({ length: before }, () => null),
    ...Array.from({ length }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) =>
    cells.slice(week * 7, week * 7 + 7),
  );
};

/** Пороги постоянные, а не от максимума месяца: яркость сравнима между месяцами. */
export const dayLevel = (minutes: number): 0 | 1 | 2 | 3 | 4 => {
  if (minutes <= 0) return 0;
  if (minutes < 30) return 1;
  if (minutes < 90) return 2;
  if (minutes < 180) return 3;
  return 4;
};

export type Fact = { readonly label: string; readonly value: string };

/** С меньшим числом сессий «стиль» — случайность. */
const MIN_SESSIONS_FOR_FACTS = 4;

const PARTS_OF_DAY = [
  { until: 6, name: "Ночью" },
  { until: 12, name: "Утром" },
  { until: 18, name: "Днём" },
  { until: 24, name: "Вечером" },
] as const;

const dayFormatter = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
});

/** «5 декабря» — число месяца `month`. */
export const dayName = (month: string, day: number): string => {
  const [year = 0, monthNumber = 1] = month.split("-").map(Number);
  return dayFormatter.format(new Date(year, monthNumber - 1, day));
};

const heaviest = <K>(entries: Iterable<readonly [K, number]>) =>
  [...entries].reduce<readonly [K, number] | undefined>(
    (best, entry) => (best === undefined || entry[1] > best[1] ? entry : best),
    undefined,
  );

export const styleFacts = (
  diary: Diary,
  month: string,
): ReadonlyArray<Fact> => {
  if (diary.sessions.length < MIN_SESSIONS_FOR_FACTS) return [];
  const byPart = new Map<string, number>();
  let weekend = 0;
  let total = 0;
  for (const visit of diary.visits) {
    // Середина захода: игра с 17:50 до 21:00 — это вечер, а не день.
    const middle = new Date(
      (visit.startedAt.getTime() + visit.endedAt.getTime()) / 2,
    );
    const part = PARTS_OF_DAY.find(({ until }) => middle.getHours() < until);
    if (part !== undefined)
      byPart.set(part.name, (byPart.get(part.name) ?? 0) + visit.minutes);
    if (visit.startedAt.getDay() % 6 === 0) weekend += visit.minutes;
    total += visit.minutes;
  }

  const facts: Fact[] = [];
  const part = heaviest(byPart);
  if (part !== undefined && part[1] >= total / 2)
    facts.push({ label: "Чаще играешь", value: part[0] });
  if (weekend >= total * 0.6)
    facts.push({ label: "Твоё время", value: "Выходные" });
  else if (weekend <= total * 0.15)
    facts.push({ label: "Твоё время", value: "Будни" });

  const longest = heaviest(
    diary.visits.map((visit) => [visit, visit.minutes] as const),
  );
  if (longest !== undefined)
    facts.push({
      label: "Самый долгий заход",
      value: `${formatMinutes(longest[1])}, ${longest[0].name}`,
    });
  const day = heaviest(diary.minutesByDay);
  if (day !== undefined && diary.minutesByDay.size > 1)
    facts.push({
      label: "Самый игровой день",
      value: `${dayName(month, day[0])}, ${formatMinutes(day[1])}`,
    });
  return facts;
};

const dayMillis = 24 * 60 * 60 * 1000;

/** По двум дням темп не посчитать. */
const MIN_DAYS_FOR_FORECAST = 3;

/** На сколько хватит минут тарифа в темпе этого месяца; `null` — безлимит или мало данных. */
export const planForecast = (
  plan: PlayerPlan,
  diary: Diary,
  now: Date,
): string | null => {
  const { remainingMinutes, nextRefillAt } = plan;
  if (remainingMinutes === null || remainingMinutes === 0) return null;
  if (diary.minutesByDay.size < MIN_DAYS_FOR_FORECAST) return null;
  const played = [...diary.minutesByDay.values()].reduce((a, b) => a + b, 0);
  const days = Math.floor(remainingMinutes / (played / now.getDate()));
  if (
    nextRefillAt !== null &&
    now.getTime() + days * dayMillis >= Date.parse(nextRefillAt)
  )
    return "В таком темпе хватит до пополнения";
  return days === 0
    ? "В таком темпе хватит меньше чем на день"
    : `В таком темпе хватит примерно на ${days} ${pluralize(days, "день", "дня", "дней")}`;
};
