// RPC `admin.logs.list`: вкладка «Логи» в админке (спека 2026-12-07
// «Логи в админке», задача 10) — читает `logs` через `queryLogs` (`@cg/db`,
// задача 2), остальное (хранение, маскирование, доставка) — дело других
// задач спеки.
import { Db, type LogQuery, queryLogs } from "@cg/db";
import type {
  AdminLogLine,
  AdminLogsPage,
  AdminLogsQuery,
  LogLevelName,
} from "@cg/rpc";
import { Effect } from "effect";

/** `limit` по умолчанию, если в `AdminLogsQuery` он не задан. */
const DEFAULT_LIMIT = 300;
/** Максимальный период выборки — длиннее обрезается до стольки до `to`. */
const MAX_PERIOD_MS = 31 * 24 * 60 * 60 * 1000;

/**
 * `minLevel` из `AdminLogsQuery` → `levels` для `queryLogs`: `Info` (как и
 * отсутствие фильтра) — это все уровни, то есть без фильтра `levels` вовсе
 * (его отсутствие в `LogQuery` не сужает выборку).
 */
const levelsForMinLevel = (
  minLevel: LogLevelName | undefined,
): ReadonlyArray<LogLevelName> | undefined => {
  switch (minLevel) {
    case undefined:
    case "Info":
      return undefined;
    case "Warn":
      return ["Warn", "Error", "Fatal"];
    case "Error":
      return ["Error", "Fatal"];
    case "Fatal":
      return ["Fatal"];
  }
};

/**
 * Читает страницу логов для вкладки «Логи» в админке: переводит
 * `AdminLogsQuery` в `LogQuery` (`@cg/db`) и отдаёт результат `queryLogs`
 * как `AdminLogsPage`. Невалидные `from`/`to` (не ISO) или `from > to` —
 * пустая страница без обращения к БД (не ошибка — админ мог просто
 * перетащить фильтр в несуществующий диапазон). Период длиннее 31 дня
 * обрезается до 31 дня до `to` — опечатка в фильтре не должна разворачивать
 * сканирование всей таблицы.
 */
export const adminLogsList = (
  query: AdminLogsQuery,
): Effect.Effect<AdminLogsPage, never, Db> =>
  Effect.gen(function* () {
    const from = new Date(query.from);
    const to = new Date(query.to);
    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      from.getTime() > to.getTime()
    ) {
      return { lines: [], hasOlder: false };
    }
    const clampedFrom =
      to.getTime() - from.getTime() > MAX_PERIOD_MS
        ? new Date(to.getTime() - MAX_PERIOD_MS)
        : from;

    // `exactOptionalPropertyTypes` запрещает `prop: undefined` явно — вместо
    // этого добавляем ключ только когда значение в `query` действительно есть.
    const levels = levelsForMinLevel(query.minLevel);
    const logQuery: LogQuery = {
      from: clampedFrom,
      to,
      limit: query.limit ?? DEFAULT_LIMIT,
      ...(query.workerId === undefined ? {} : { workerId: query.workerId }),
      ...(query.cloudServer === undefined
        ? {}
        : { cloudServer: query.cloudServer }),
      ...(query.sessionId === undefined ? {} : { sessionId: query.sessionId }),
      ...(query.installJobId === undefined
        ? {}
        : { installJobId: query.installJobId }),
      ...(query.sources === undefined ? {} : { sources: query.sources }),
      ...(levels === undefined ? {} : { levels }),
      ...(query.text === undefined ? {} : { text: query.text }),
      ...(query.before === undefined
        ? {}
        : { before: { at: new Date(query.before.at), id: query.before.id } }),
      ...(query.afterId === undefined ? {} : { afterId: query.afterId }),
    };

    const { rows, hasOlder } = yield* queryLogs(logQuery);
    const lines: ReadonlyArray<AdminLogLine> = rows.map((row) => ({
      id: row.id,
      at: row.at.toISOString(),
      source: row.source,
      stream: row.stream,
      level: row.level,
      message: row.message,
      fields: row.fields ?? null,
      workerId: row.workerId,
      sessionId: row.sessionId,
      installJobId: row.installJobId,
      cloudServer: row.cloudServer,
    }));
    return { lines, hasOlder };
  });
