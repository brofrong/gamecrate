// Вкладка «Логи» (`admin.logs.list`).
import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { LogLevelName, LogSource } from "../logs";
import { IntBetween } from "./common";

/** Опознавательные поля фильтра логов — короче 64 (все id в системе короче). */
const LogId = Schema.String.check(Schema.isMaxLength(64));

/**
 * Фильтр и страница логов. `minLevel` — нижняя граница уровня (`Info` — все,
 * `Warn` — Warn/Error/Fatal, `Error` — Error/Fatal). `from`/`to`
 * не парсятся или `from > to` — пустая страница, а не ошибка; период длиннее
 * 31 дня обрезается до 31 дня до `to`. `before` — более старая страница,
 * `afterId` — дозагрузка новых строк (зеркало `LogQuery` из `@cg/db`).
 * `limit` по умолчанию 300.
 */
export const AdminLogsQuery = Schema.Struct({
  workerId: Schema.optional(LogId),
  cloudServer: Schema.optional(LogId),
  sessionId: Schema.optional(LogId),
  installJobId: Schema.optional(LogId),
  sources: Schema.optional(Schema.Array(LogSource)),
  minLevel: Schema.optional(LogLevelName),
  text: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  from: Schema.String,
  to: Schema.String,
  before: Schema.optional(Schema.Struct({ at: Schema.String, id: Schema.Int })),
  afterId: Schema.optional(Schema.Int),
  limit: Schema.optional(IntBetween(1, 1000)),
});
export type AdminLogsQuery = typeof AdminLogsQuery.Type;

/** Строка лога — зеркало `LogRow` (`@cg/db`) со строковым `at`. */
export const AdminLogLine = Schema.Struct({
  id: Schema.Int,
  at: Schema.String,
  source: LogSource,
  stream: Schema.NullOr(Schema.String),
  level: LogLevelName,
  message: Schema.String,
  fields: Schema.NullOr(Schema.Unknown),
  workerId: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(Schema.String),
  installJobId: Schema.NullOr(Schema.String),
  cloudServer: Schema.NullOr(Schema.String),
});
export type AdminLogLine = typeof AdminLogLine.Type;

/** Страница строк логов. `hasOlder` — есть более старые строки (см. `queryLogs`). */
export const AdminLogsPage = Schema.Struct({
  lines: Schema.Array(AdminLogLine),
  hasOlder: Schema.Boolean,
});
export type AdminLogsPage = typeof AdminLogsPage.Type;

export const logsRpcs = {
  list: Rpc.make("admin.logs.list", {
    payload: AdminLogsQuery,
    success: AdminLogsPage,
  }),
};
