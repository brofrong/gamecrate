// Единая таблица логов: агент, Steam/контейнеры, загрузка облачных серверов
// и оркестратор — всё в одном месте (спека 2026-12-07 «Логи в админке»).
import {
  bigserial,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import type { LogLevelName, LogSource } from "@cg/rpc";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

// Те же значения, что `LogSource`/`LogLevelName` в @cg/rpc (packages/rpc/src/logs.ts):
// drizzle-kit транспилирует файлы схемы без алиасов монорепы, рантайм-импорт
// из другого пакета сюда не резолвится — как `gameEnds`/`sessionStates` в
// `sessions.ts` и `maxResolutions` в `tariffs.ts`, значения просто повторяются
// локальной константой. `satisfies` на компиляции подтверждает, что список не
// расходится с rpc.
const logSources = [
  "agent",
  "steam",
  "container",
  "boot",
  "orchestrator",
] as const satisfies readonly LogSource[];

const logLevels = [
  "Info",
  "Warn",
  "Error",
  "Fatal",
] as const satisfies readonly LogLevelName[];

/**
 * Строка лога (спека §«Хранение»). `at` — время события на источнике (агент,
 * Steam, контейнер, консоль загрузки, оркестратор); `receivedAt` — когда
 * строка попала в базу (для разбора задержки доставки). `source`/`stream` —
 * откуда строка и, у `source: "steam" | "container"`, имя файла/потока
 * (`content_log`, `stdout`…), см. `LogSource` в `@cg/rpc`. `fields` — JSON-поля
 * строки, уже прошедшие маскирование секретов (`safeFields` в
 * `@cg/rpc/logs.ts`) до вставки. `workerId`/`sessionId`/`installJobId`/
 * `cloudServer` (имя облачного сервера) — привязка, где она известна на
 * момент строки; без внешних ключей намеренно — строка должна пережить
 * удалённый сервер/сессию/установку, чтобы разбор сбоя оставался возможным
 * (конкретно из-за этого завели всю задачу — Green Hell 7 декабря). Индексы —
 * под фильтры вкладки «Логи» в админке: по каждому из id вместе со временем,
 * и отдельно по времени для общего поиска без фильтра по объекту.
 */
export const logs = pgTable(
  "logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamptz("at").notNull(),
    receivedAt: timestamptz("received_at").notNull().defaultNow(),
    source: text("source", { enum: logSources }).notNull(),
    stream: text("stream"),
    level: text("level", { enum: logLevels }).notNull(),
    message: text("message").notNull(),
    fields: jsonb("fields").$type<Record<string, unknown>>(),
    workerId: text("worker_id"),
    sessionId: text("session_id"),
    installJobId: text("install_job_id"),
    cloudServer: text("cloud_server"),
  },
  (t) => [
    index("logs_at_idx").on(t.at),
    index("logs_worker_at_idx").on(t.workerId, t.at),
    index("logs_session_at_idx").on(t.sessionId, t.at),
    index("logs_install_at_idx").on(t.installJobId, t.at),
    index("logs_cloud_at_idx").on(t.cloudServer, t.at),
  ],
);

export type LogRow = typeof logs.$inferSelect;
export type NewLogRow = typeof logs.$inferInsert;
