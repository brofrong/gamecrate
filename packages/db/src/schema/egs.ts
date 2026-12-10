// Каталог Epic Games Store, привязанные аккаунты Epic (device code flow), попытки
// привязки и очередь отзыва refresh-токенов.
//
// Диапазон appId повторяет `EGS_APP_ID_MIN/MAX` из `@cg/rpc` литералами:
// drizzle-kit транспилирует схему без алиасов монорепы, рантайм-импорт корня
// `@cg/rpc` здесь не резолвится.
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgSequence,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { epicAccountStates, epicLoginStates } from "@cg/rpc/literals";
import { user } from "./auth";
import { games } from "./library";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/** У игр EGS нет числового appId, как у Steam, — выдаём из своего диапазона. */
export const egsAppIdSeq = pgSequence("egs_app_id_seq", {
  startWith: 1800000000,
  minValue: 1800000000,
  maxValue: 1899999999,
});

/**
 * Игра EGS; строка `games` заводится с тем же `appId` (имя = `title`). `appName`
 * — ID Epic, ключ upsert. `buildVersion` — последняя сборка `Live`, сверяется,
 * чтобы не переустанавливать. `thirdParty` — сторонний лаунчер (EA, Ubisoft),
 * такую игру не запустить. `blockedReason` — админ скрыл игру. `catalogFetchedAt
 * = null` — каталожные поля у Epic ещё не брали (игра известна только по манифесту).
 */
export const egsGames = pgTable(
  "egs_games",
  {
    appId: integer("app_id")
      .primaryKey()
      .references(() => games.appId),
    appName: text("app_name").notNull().unique(),
    namespace: text("namespace").notNull(),
    catalogItemId: text("catalog_item_id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    developer: text("developer"),
    coverUrl: text("cover_url"),
    heroUrl: text("hero_url"),
    buildVersion: text("build_version"),
    thirdParty: text("third_party"),
    blockedReason: text("blocked_reason"),
    catalogFetchedAt: timestamptz("catalog_fetched_at"),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      "egs_games_app_id_range",
      sql`${t.appId} >= 1800000000 and ${t.appId} <= 1899999999`,
    ),
  ],
);

export { epicAccountStates };
export type EpicAccountState = (typeof epicAccountStates)[number];

/**
 * Аккаунт Epic: один на пользователя и один пользователь на аккаунт. `sealed` —
 * refresh-токен в формате `steamLoginSeeds.sealed`, в открытом виде не хранится.
 * `refreshExpiresAt` — токен протухнет у Epic сам. `relink` — обновление токена
 * не удалось, библиотека Epic недоступна до повторной привязки.
 * `syncRequestedAt` — синхронизация запрошена (`epic.refresh` или фоновый цикл),
 * `syncedAt` — последняя успешная, `syncError` — причина последней неудачи.
 */
export const epicAccounts = pgTable(
  "epic_accounts",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().unique(),
    displayName: text("display_name").notNull(),
    sealed: text("sealed").notNull(),
    refreshExpiresAt: timestamptz("refresh_expires_at").notNull(),
    state: text("state", { enum: epicAccountStates }).notNull().default("ok"),
    syncedAt: timestamptz("synced_at"),
    syncRequestedAt: timestamptz("sync_requested_at"),
    syncError: text("sync_error"),
    linkedAt: timestamptz("linked_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "epic_accounts_state_check",
      sql`${t.state} in ('ok', 'relink')`,
    ),
  ],
);

export { epicLoginStates };
export type EpicLoginState = (typeof epicLoginStates)[number];

/**
 * Попытка привязки Epic (device code flow). `userCode`/`verifyUrl` — `null`, пока
 * код не выдан (`pending`); `expiresAt` — срок кода у Epic, `reason` — причина
 * `failed`. Прежние попытки не удаляются — берётся последняя.
 */
export const epicLogins = pgTable(
  "epic_logins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    state: text("state", { enum: epicLoginStates }).notNull(),
    userCode: text("user_code"),
    verifyUrl: text("verify_url"),
    reason: text("reason"),
    expiresAt: timestamptz("expires_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("epic_logins_user_id_created_at_idx").on(t.userId, t.createdAt),
    check(
      "epic_logins_state_check",
      sql`${t.state} in ('pending', 'waiting', 'done', 'expired', 'failed', 'cancelled')`,
    ),
  ],
);

/**
 * Очередь отзыва refresh-токенов Epic: отзыв по сети идёт фоновым циклом, а не в
 * запросе игрока. `userId` без FK — пользователь мог быть уже удалён. `retryAt` —
 * не повторять раньше (сеть/5xx/429 у Epic); `null` — забирать в любой тик.
 */
export const epicRevocations = pgTable("epic_revocations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull(),
  accountId: text("account_id").notNull(),
  sealed: text("sealed").notNull(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  retryAt: timestamptz("retry_at"),
});
