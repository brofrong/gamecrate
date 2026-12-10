// Только чтение: хранение, маскирование и доставку логов делают оркестратор и агент.
import { Db, type LogQuery, queryLogs } from "@cg/db";
import type {
  AdminLogLine,
  AdminLogsPage,
  AdminLogsQuery,
  LogLevelName,
} from "@cg/rpc";
import { Effect } from "effect";

const DEFAULT_LIMIT = 300;
/** Максимальный период выборки — длиннее обрезается до стольки до `to`. */
const MAX_PERIOD_MS = 31 * 24 * 60 * 60 * 1000;

/** `Info` — это все уровни, поэтому фильтр `levels` не нужен. */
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
 * Невалидный диапазон даёт пустую страницу, а не ошибку. Период обрезается до
 * `MAX_PERIOD_MS`, чтобы опечатка в фильтре не сканировала всю таблицу.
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

    // `exactOptionalPropertyTypes` запрещает явный `prop: undefined`.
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
