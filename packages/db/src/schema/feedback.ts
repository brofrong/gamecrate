// Отзывы игроков: опрос после сессии и баг-репорт. Картинки — в Postgres (`bytea`), а не в
// S3: их мало, до 1 МиБ каждая, и смотрит их только админ.
import { feedbackImageSlots, feedbackKinds } from "@cg/rpc/literals";
import {
  bytea,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { user } from "./auth";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/**
 * `answers` — `SurveyAnswers` из `@cg/rpc` у опроса, у баг-репорта `null`; читатель
 * декодирует схемой. Сессия и игра без FK: отзыв переживает удалённую игру. Один опрос
 * на сессию — частичный уникальный индекс.
 */
export const feedback = pgTable(
  "feedback",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: feedbackKinds }).notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sessionId: text("session_id"),
    appId: integer("app_id"),
    answers: jsonb("answers").$type<unknown>(),
    text: text("text"),
    page: text("page"),
    userAgent: text("user_agent"),
    /** Админ подтвердил, что это ошибка; только у баг-репорта. */
    confirmedAt: timestamptz("confirmed_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("feedback_survey_session_idx")
      .on(t.sessionId)
      .where(sql`${t.kind} = 'survey'`),
    index("feedback_created_idx").on(t.createdAt),
  ],
);

export const feedbackImages = pgTable(
  "feedback_images",
  {
    id: text("id").primaryKey(),
    feedbackId: text("feedback_id")
      .notNull()
      .references(() => feedback.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    slot: text("slot", { enum: feedbackImageSlots }).notNull(),
    bytes: bytea("bytes").notNull(),
  },
  (t) => [index("feedback_images_feedback_idx").on(t.feedbackId)],
);

/** «✕» на плашке опроса: по этой сессии больше не спрашиваем. */
export const feedbackDismissals = pgTable(
  "feedback_dismissals",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.sessionId] })],
);
