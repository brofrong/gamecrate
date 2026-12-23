// Каталог игр Steam и библиотеки пользователей.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import type { OwnGameControl, OwnGameSource, SteamCollection } from "@cg/rpc";
import { user } from "./auth";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const games = pgTable("games", {
  appId: integer("app_id").primaryKey(),
  name: text("name").notNull(),
  // Рейтинг ProtonDB; "pending" — ещё не проверяли или ProtonDB не знает игру.
  protonTier: text("proton_tier").notNull().default("pending"),
  protonCheckedAt: timestamptz("proton_checked_at"),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const userGames = pgTable(
  "user_games",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    appId: integer("app_id")
      .notNull()
      .references(() => games.appId),
    playtimeMinutes: integer("playtime_minutes").notNull().default(0),
    // Из `GetOwnedGames`; `null` — Steam не сказал или игру не запускали.
    steamLastPlayedAt: timestamptz("steam_last_played_at"),
    syncedAt: timestamptz("synced_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.appId] }),
    index("user_games_app_id_idx").on(t.appId),
  ],
);

/**
 * Данные клиента Steam из профиля игрока, пишет оркестратор. Верны только для `steamId`: у
 * перепривязанного аккаунта строку не используют. `collections: null` — ещё не прочитаны;
 * `lastPlayed` — appId → секунды Unix.
 */
export const steamLibraries = pgTable("steam_libraries", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  steamId: text("steam_id").notNull(),
  collections: jsonb("collections").$type<ReadonlyArray<SteamCollection>>(),
  lastPlayed: jsonb("last_played")
    .$type<Readonly<Record<string, number>>>()
    .notNull()
    .default({}),
  updatedAt: timestamptz("updated_at").notNull(),
});

/**
 * Кэш Steam Store `appdetails`, 7 суток от `fetchedAt`. `found = false` (Steam не
 * знает игру) тоже кэшируется, чтобы не спрашивать Steam на каждом открытии.
 * `achievementsFetchedAt: null` — схему достижений ещё не брали.
 */
export const gameDetails = pgTable("game_details", {
  appId: integer("app_id")
    .primaryKey()
    .references(() => games.appId, { onDelete: "cascade" }),
  fetchedAt: timestamptz("fetched_at").notNull(),
  found: boolean("found").notNull(),
  shortDescription: text("short_description"),
  aboutTheGame: text("about_the_game"),
  developers: text("developers").array(),
  publishers: text("publishers").array(),
  genres: text("genres").array(),
  releaseDate: text("release_date"),
  metacriticScore: integer("metacritic_score"),
  metacriticUrl: text("metacritic_url"),
  controllerSupport: text("controller_support"),
  linux: boolean("linux").notNull().default(false),
  achievementsTotal: integer("achievements_total").notNull().default(0),
  screenshots:
    jsonb("screenshots").$type<Array<{ thumb: string; full: string }>>(),
  movies: jsonb("movies").$type<
    Array<{
      name: string;
      thumbnail: string;
      hls: string;
      highlight: boolean;
    }>
  >(),
  achievementsFetchedAt: timestamptz("achievements_fetched_at"),
});

/**
 * Игры, чей античит не пускает с Linux (список AreWeAntiCheatYet). Без ссылки на `games`: там
 * только игры, которые уже есть у кого-то в библиотеке. `storeId` — appid Steam или namespace
 * Epic. Таблицу целиком заменяет api раз в сутки.
 */
export const antiCheatGames = pgTable(
  "anti_cheat_games",
  {
    store: text("store").$type<"steam" | "epic">().notNull(),
    storeId: text("store_id").notNull(),
    antiCheats: text("anti_cheats").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.store, t.storeId] })],
);

/**
 * Своя сборка вне Steam; check дублирует `OWN_APP_ID_MIN` из `@cg/rpc`. `version` —
 * текущая версия из `own_game_versions`, `null` — готовой ещё нет (игру не запускают).
 * Путь на месте — `<slug>/<version>/`, фактическое на воркере — `WorkerStats.ownGames`
 * (может отставать). `published` включает только админ: новая игра выходит скрытой.
 * Картинки — имена файлов в S3. `deletingAt` — идёт удаление: копии убирает оркестратор,
 * строка `games` остаётся ради истории сессий.
 */
export const ownGames = pgTable(
  "own_games",
  {
    appId: integer("app_id")
      .primaryKey()
      .references(() => games.appId),
    slug: text("slug").notNull().unique(),
    version: text("version"),
    published: boolean("published").notNull().default(false),
    description: text("description").notNull().default(""),
    controls: jsonb("controls")
      .$type<Array<OwnGameControl>>()
      .notNull()
      .default([]),
    source: jsonb("source").$type<OwnGameSource>(),
    cover: text("cover"),
    header: text("header"),
    hero: text("hero"),
    screenshots: jsonb("screenshots")
      .$type<Array<string>>()
      .notNull()
      .default([]),
    deletingAt: timestamptz("deleting_at"),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (_t) => [check("own_games_app_id_range", sql`app_id >= 1900000000`)],
);

/** Steam `GetSchemaForGame`; срок жизни — как у `game_details`. */
export const gameAchievements = pgTable(
  "game_achievements",
  {
    appId: integer("app_id")
      .notNull()
      .references(() => games.appId, { onDelete: "cascade" }),
    apiName: text("api_name").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    icon: text("icon").notNull(),
    iconGray: text("icon_gray").notNull(),
    hidden: boolean("hidden").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.appId, t.apiName] })],
);
