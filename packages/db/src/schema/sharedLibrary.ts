// Общая библиотека игр облачных серверов (NFS Selectel): опубликованные версии игр
// и рантаймы Steam. Пути — относительно корня хранилища.
import {
  bigint,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { games } from "./library";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Версия игры в хранилище (`games/<appId>/<buildId>`). `prefixProton` — сборка Proton,
 * которой сделан шаблон префикса; `null` — шаблона нет. `runtimes` — пути рантаймов
 * (`runtimes/…`), нужных версии. `deletingAt` — идёт удаление: версию не запускают,
 * строка живёт до итога агента; сбой снимает пометку и пишет `deleteError`.
 */
export const sharedVersions = pgTable(
  "shared_versions",
  {
    id: text("id").primaryKey(),
    appId: integer("app_id")
      .notNull()
      .references(() => games.appId),
    buildId: text("build_id").notNull(),
    path: text("path").notNull().unique(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    egsCatalogBuild: text("egs_catalog_build"),
    prefixProton: text("prefix_proton"),
    runtimes: jsonb("runtimes").$type<Array<string>>().notNull().default([]),
    publishedAt: timestamptz("published_at").notNull(),
    deletingAt: timestamptz("deleting_at"),
    deleteError: text("delete_error"),
  },
  (t) => [unique("shared_versions_app_build_key").on(t.appId, t.buildId)],
);

/** Рантайм Steam (Proton, Steam Linux Runtime). FK на `games` нет: это не игры каталога. */
export const sharedRuntimes = pgTable(
  "shared_runtimes",
  {
    appId: integer("app_id").notNull(),
    buildId: text("build_id").notNull(),
    path: text("path").notNull().unique(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    publishedAt: timestamptz("published_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.appId, t.buildId] })],
);
