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

/**
 * Запас по краям периода у ссылок «Логи»: событие прямо на границе жизни объекта (старт и
 * конец воркера, сессии, установки, облачного сервера) всё равно должно быть видно.
 */
export const LOGS_LINK_MARGIN_MS = 5 * 60_000;

/** «Следить»: раз в сколько опрашивать новые строки (`afterId`). */
export const LOGS_FOLLOW_INTERVAL_MS = 3000;

/**
 * Предел строк при «следить»: вкладку оставляют открытой на долго живущий объект, и без
 * предела массив в `useState` рано или поздно кладёт вкладку браузера. Только для опроса:
 * подгрузку старых строк пользователь просит явно, её не обрезаем.
 */
export const LOGS_TAB_MAX_LINES = 5000;

/** Строки уже отсортированы `mergeLines` по возрастанию, поэтому самые новые — хвост. */
export const capLines = (
  lines: ReadonlyArray<AdminLogLine>,
  max: number = LOGS_TAB_MAX_LINES,
): AdminLogLine[] =>
  lines.length <= max ? [...lines] : lines.slice(lines.length - max);

/** Нет фильтра по периоду (`toQuery`) — за столько до текущего момента. */
const DEFAULT_PERIOD_MS = 3600_000;

/** Литералы берутся из схемы `@cg/rpc`, чтобы форма фильтра и разбор адреса не разошлись. */
export const LOG_SOURCES: ReadonlyArray<LogSource> = LogSource.literals;
export const LOG_LEVELS: ReadonlyArray<LogLevelName> = LogLevelName.literals;

const isLogSource = (value: string): value is LogSource =>
  (LOG_SOURCES as ReadonlyArray<string>).includes(value);
const isLogLevel = (value: string): value is LogLevelName =>
  (LOG_LEVELS as ReadonlyArray<string>).includes(value);

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** Нестроковые значения и неизвестные `source`/`level` отбрасываются молча, чтобы неверная ссылка не ломала вкладку. */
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

/** `end === null` — объект ещё жив: ссылка без `to`, вкладка откроется с включённым «следить». */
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

/** Нет `from` — последний час до `now`, нет `to` — сам `now`. */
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
