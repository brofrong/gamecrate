import { achievementFactKinds } from "@cg/rpc/literals";
import { pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "./auth";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

const userId = () =>
  text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });

/** Полученные ачивки; `openedAt: null` — ещё запечатана. Строки не удаляются и не отзываются. */
export const userAchievements = pgTable(
  "user_achievements",
  {
    userId: userId(),
    achievementId: text("achievement_id").notNull(),
    earnedAt: timestamptz("earned_at").notNull(),
    openedAt: timestamptz("opened_at"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.achievementId] })],
);

export type AchievementFactKind = (typeof achievementFactKinds)[number];

/** Факты, которых задним числом не восстановить; `item` — предмет факта, свой у каждого вида. */
export const achievementFacts = pgTable(
  "achievement_facts",
  {
    userId: userId(),
    kind: text("kind", { enum: achievementFactKinds }).notNull(),
    item: text("item").notNull(),
    at: timestamptz("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.item] })],
);

/**
 * `timeZone` — имя IANA, как прислал сайт. `checkedAt` — последний фоновый проход: по нему проход
 * находит сессии, которые закончились, пока api не работал.
 */
export const achievementPlayers = pgTable("achievement_players", {
  userId: userId().primaryKey(),
  timeZone: text("time_zone"),
  checkedAt: timestamptz("checked_at"),
});
