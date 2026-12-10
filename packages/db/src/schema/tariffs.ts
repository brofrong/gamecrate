// Тарифы, пакеты часов, выдачи тарифов и начисления минут. Непересечение
// выдач схема не проверяет. Ровно один тариф по умолчанию — для пользователя без
// активной выдачи; если его нет, действует `FALLBACK_TARIFF`, чтобы никогда не
// запрещать игру.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { streamResolutions } from "@cg/rpc/literals";
import { user } from "./auth";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const tariffs = pgTable(
  "tariffs",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().unique(),
    priceRub: integer("price_rub"),
    queuePriority: integer("queue_priority").notNull().default(0),
    // `null` — безлимит (без переноса остатка, см. `rollover`).
    monthlyMinutes: integer("monthly_minutes"),
    rollover: boolean("rollover").notNull().default(false),
    maxResolution: text("max_resolution", { enum: streamResolutions })
      .notNull()
      .default("1440p"),
    maxBitrateMbps: integer("max_bitrate_mbps").notNull().default(40),
    // `null` — без ограничения длины сессии.
    maxSessionMinutes: integer("max_session_minutes"),
    isDefault: boolean("is_default").notNull().default(false),
    archivedAt: timestamptz("archived_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("tariffs_default_idx")
      .on(t.isDefault)
      .where(sql`${t.isDefault}`),
  ],
);
export type TariffRow = typeof tariffs.$inferSelect;

/** Разовый пакет часов сверх тарифа; здесь только каталог, продажа — отдельно. */
export const hourPacks = pgTable("hour_packs", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  minutes: integer("minutes").notNull(),
  priceRub: integer("price_rub"),
  archivedAt: timestamptz("archived_at"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

/**
 * Выдача тарифа. `endsAt = null` — бессрочно (до следующей выдачи или отмены).
 * `grantedBy = null` — покупка или системная выдача.
 */
export const tariffGrants = pgTable(
  "tariff_grants",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tariffId: text("tariff_id")
      .notNull()
      .references(() => tariffs.id),
    startsAt: timestamptz("starts_at").notNull(),
    endsAt: timestamptz("ends_at"),
    grantedBy: text("granted_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("tariff_grants_user_starts_idx").on(t.userId, t.startsAt.desc()),
  ],
);

/**
 * Начисление минут сверх тарифа; только пополнения, списание считается отдельно.
 * `grantedBy = null` — автоматическое начисление (покупка).
 */
export const minuteCredits = pgTable(
  "minute_credits",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    minutes: integer("minutes").notNull(),
    comment: text("comment").notNull().default(""),
    grantedBy: text("granted_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("minute_credits_user_created_idx").on(t.userId, t.createdAt),
    check("minute_credits_minutes_positive", sql`${t.minutes} > 0`),
  ],
);
