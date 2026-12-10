// Единая таблица логов: агент, Steam/контейнеры, загрузка облачных серверов и
// оркестратор.
import {
  bigserial,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { logLevels, logSources } from "@cg/rpc/literals";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/**
 * `at` — время на источнике, `receivedAt` — вставки (задержка доставки). `stream`
 * — файл/поток у `steam`/`container`. `fields` маскируются (`safeFields`) до
 * вставки. Привязки без FK намеренно: строка переживает удалённый сервер,
 * сессию или установку, чтобы сбой можно было разобрать. `cloudServer` — имя
 * облачного сервера (`cloud_servers.name`), не id; у строк `boot` в `workerId` то же имя.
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
