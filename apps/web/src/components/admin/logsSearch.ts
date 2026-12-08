// Чистая логика вкладки «Логи» (`LogsTab.tsx`), отдельно от React — проще тестировать без
// рендера. `parseLogsSearch`/`toQuery` переводят адрес маршрута (`LogsSearch`) в
// `AdminLogsQuery` (Task 10, `admin.logs.list`); `logsLink` строит переход на вкладку с
// полем и периодом с запасом в обе стороны — событие прямо на границе периода объекта
// (старт/конец воркера, сессии, установки, облачного сервера) всё равно должно быть
// видно; `mergeLines` склеивает страницы без дублей для «следить» и подгрузки старых строк.
import type { AdminLogLine, AdminLogsQuery } from "@cg/rpc";
import { LogLevelName, LogSource } from "@cg/rpc";

export type LogsSearch = {
  worker?: string;
  cloud?: string;
  session?: string;
  install?: string;
  source?: LogSource;
  level?: LogLevelName;
  q?: string;
  from?: string;
  to?: string;
};

/** Запас по краям периода у ссылок «Логи» — см. комментарий в начале файла. */
export const LOGS_LINK_MARGIN_MS = 5 * 60_000;

/** «Следить»: раз в сколько опрашивать новые строки (`afterId`). */
export const LOGS_FOLLOW_INTERVAL_MS = 3000;

/**
 * Сколько строк держать в памяти вкладки при «следить» (итоговое ревью,
 * Important M7): вкладку открывают на долго идущий объект (воркер, сессия) и
 * оставляют открытой — без предела массив строк в `useState` растёт
 * неограниченно, пока вкладка открыта, и рано или поздно кладёт вкладку
 * браузера. Применяется только к результату опроса (`LogsTab.poll`), не к
 * исходной загрузке и не к подгрузке старых строк по скроллу — там пользователь
 * явно просит историю, и обрезать её сразу же после подгрузки бессмысленно.
 */
export const LOGS_TAB_MAX_LINES = 5000;

/**
 * Обрезает строки (уже отсортированные `mergeLines` по возрастанию `(at,
 * id)`) до `max` самых новых — хвост массива. Короче `max` — возвращает копию
 * без изменений.
 */
export const capLines = (
  lines: ReadonlyArray<AdminLogLine>,
  max: number = LOGS_TAB_MAX_LINES,
): AdminLogLine[] =>
  lines.length <= max ? [...lines] : lines.slice(lines.length - max);

/** Нет фильтра по периоду (`toQuery`) — за столько до текущего момента. */
const DEFAULT_PERIOD_MS = 3600_000;

/**
 * Источники и уровни логов — те же литералы, что в схеме `@cg/rpc` (`LogSource`/
 * `LogLevelName`), а не отдельный список: единственное место, где они перечислены,
 * чтобы форма фильтра (`LogsTab.tsx`) и разбор адреса (ниже) не могли разойтись.
 */
export const LOG_SOURCES: ReadonlyArray<LogSource> = LogSource.literals;
export const LOG_LEVELS: ReadonlyArray<LogLevelName> = LogLevelName.literals;

const isLogSource = (value: string): value is LogSource =>
  (LOG_SOURCES as ReadonlyArray<string>).includes(value);
const isLogLevel = (value: string): value is LogLevelName =>
  (LOG_LEVELS as ReadonlyArray<string>).includes(value);

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * `LogsSearch` из сырого `search` маршрута: значения не строкового типа и неизвестные
 * `source`/`level` отбрасываются молча (а не ломают всю вкладку неверной ссылкой).
 */
export const parseLogsSearch = (
  search: Record<string, unknown>,
): LogsSearch => {
  const worker = asString(search.worker);
  const cloud = asString(search.cloud);
  const session = asString(search.session);
  const install = asString(search.install);
  const sourceRaw = asString(search.source);
  const source =
    sourceRaw !== undefined && isLogSource(sourceRaw) ? sourceRaw : undefined;
  const levelRaw = asString(search.level);
  const level =
    levelRaw !== undefined && isLogLevel(levelRaw) ? levelRaw : undefined;
  const q = asString(search.q);
  const from = asString(search.from);
  const to = asString(search.to);
  return {
    ...(worker === undefined ? {} : { worker }),
    ...(cloud === undefined ? {} : { cloud }),
    ...(session === undefined ? {} : { session }),
    ...(install === undefined ? {} : { install }),
    ...(source === undefined ? {} : { source }),
    ...(level === undefined ? {} : { level }),
    ...(q === undefined ? {} : { q }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
};

const toIso = (value: Date | string): string =>
  typeof value === "string" ? value : value.toISOString();

/**
 * Переход на вкладку «Логи» по объекту (воркер/облачный сервер/сессия/установка):
 * `from` — `start` минус запас, `to` — `end` плюс запас; `end === null` (объект ещё
 * жив — например, воркер, который сейчас онлайн) — без `to` вовсе, вкладка покажет
 * его с включённым «следить».
 */
export const logsLink = (
  filter: Pick<LogsSearch, "worker" | "cloud" | "session" | "install">,
  start: Date | string,
  end: Date | string | null,
): { tab: "logs" } & LogsSearch => ({
  tab: "logs",
  ...filter,
  from: new Date(
    new Date(toIso(start)).getTime() - LOGS_LINK_MARGIN_MS,
  ).toISOString(),
  ...(end === null
    ? {}
    : {
        to: new Date(
          new Date(toIso(end)).getTime() + LOGS_LINK_MARGIN_MS,
        ).toISOString(),
      }),
});

/**
 * `LogsSearch` → `AdminLogsQuery`: нет `from` — последний час до `now`, нет `to` —
 * сам `now` (вкладка только открыта или «следить» включено без заданного конца).
 */
export const toQuery = (s: LogsSearch, now: Date): AdminLogsQuery => ({
  from: s.from ?? new Date(now.getTime() - DEFAULT_PERIOD_MS).toISOString(),
  to: s.to ?? now.toISOString(),
  ...(s.worker === undefined ? {} : { workerId: s.worker }),
  ...(s.cloud === undefined ? {} : { cloudServer: s.cloud }),
  ...(s.session === undefined ? {} : { sessionId: s.session }),
  ...(s.install === undefined ? {} : { installJobId: s.install }),
  ...(s.source === undefined ? {} : { sources: [s.source] }),
  ...(s.level === undefined ? {} : { minLevel: s.level }),
  ...(s.q === undefined ? {} : { text: s.q }),
});

/** Склеивает две страницы строк без дублей по `id`, в порядке `(at, id)` по возрастанию. */
export const mergeLines = (
  a: ReadonlyArray<AdminLogLine>,
  b: ReadonlyArray<AdminLogLine>,
): AdminLogLine[] => {
  const byId = new Map<number, AdminLogLine>();
  for (const line of a) byId.set(line.id, line);
  for (const line of b) byId.set(line.id, line);
  return Array.from(byId.values()).sort((x, y) =>
    x.at === y.at ? x.id - y.id : x.at < y.at ? -1 : 1,
  );
};
