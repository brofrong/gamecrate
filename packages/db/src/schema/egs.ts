// Каталог Epic Games Store и привязка аккаунтов Epic (план «Epic Games
// Store», 2026-12-07, задача 2): каталог игр EGS со своим диапазоном appId,
// привязанные аккаунты (device code flow), попытки привязки и отзывы
// refresh-токена при отвязке/сбросе (чтобы Task 3 мог их реально отозвать у
// Epic, не держа сам токен в открытом виде дольше необходимого).
//
// Диапазон appId — `EGS_APP_ID_MIN/MAX` в `@cg/rpc` (`egs.ts`); сюда значения
// просто повторяются литералами: drizzle-kit транспилирует файлы схемы без
// алиасов монорепы, рантайм-импорт из другого пакета сюда не резолвится — как
// `OWN_APP_ID_MIN` в `own_games_app_id_range` (`library.ts`) и
// `maxResolutions` в `tariffs.ts`.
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
import { user } from "./auth";
import { games } from "./library";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Выдача `appId` каталога EGS: `nextval('egs_app_id_seq')` в `upsertEgsGames`
 * (`egs.ts`) заводит новую игру в её диапазоне (у игр EGS нет собственного
 * числового appId, как у Steam). Границы — как `EGS_APP_ID_MIN/MAX`
 * (1_800_000_000..1_899_999_999, ниже диапазона своих игр).
 */
export const egsAppIdSeq = pgSequence("egs_app_id_seq", {
  startWith: 1800000000,
  minValue: 1800000000,
  maxValue: 1899999999,
});

/**
 * Игра каталога Epic Games Store. `appId` — в диапазоне `egs_games_app_id_range`
 * (проверка дублирует `EGS_APP_ID_MIN/MAX` в БД), строка `games` заводится тем
 * же `appId` (имя = `title`). `appName` — человекочитаемый ID Epic (ключ
 * `upsertEgsGames`, строка каталога запросов библиотек игроков), `namespace`/
 * `catalogItemId` — ID каталога Epic нужные для скачивания и обращений к API.
 * `buildVersion` — последняя известная версия сборки `Live` (сравнивается при
 * установке, чтобы не переустанавливать то, что уже стоит на сервере).
 * `thirdParty` — сторонний лаунчер из поля Epic `ThirdPartyManagedApp`
 * (например, EA/Ubisoft) — такую игру через наш клиент не запустить, см.
 * `egsNotRunnable`. `blockedReason` — админ скрыл игру вручную (пометка,
 * видна только админке). `catalogFetchedAt` — когда последний раз брали
 * каталожные поля (`title`/`description`/`developer`/`coverUrl`/`heroUrl`/
 * `thirdParty`) у Epic; `null` — ещё не брали (игра известна только по
 * манифесту сборки, без карточки каталога).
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

/** Состояние привязанного аккаунта Epic — как `EpicAccountState` в `@cg/rpc`. */
export const epicAccountStates = ["ok", "relink"] as const;
export type EpicAccountState = (typeof epicAccountStates)[number];

/**
 * Привязанный аккаунт Epic (device code flow, план «Epic Games Store»):
 * ровно один на пользователя (PK — `userId`) и ровно один пользователь на
 * аккаунт Epic (`accountId` unique — как `account_provider_account_idx` для
 * обычных провайдеров Better Auth). `sealed` — запечатанный refresh-токен
 * (формат как `steamLoginSeeds.sealed`: iv ‖ tag ‖ AES-256-GCM(JSON)), сам
 * токен нигде в открытом виде не хранится. `refreshExpiresAt` — когда токен
 * протухнет сам у Epic, даже если игрок ничего не делал. `state` — `relink`,
 * когда обновление токена не удалось (протух/отозван) и библиотека Epic
 * недоступна игроку, пока он не подключит аккаунт заново (`epicRelinkReason`
 * в `@cg/rpc`). `syncRequestedAt` — запрошена синхронизация библиотеки
 * (`epic.refresh` или фоновый цикл Task 3), `syncedAt` — когда она последний
 * раз реально прошла успешно, `syncError` — причина последней неудачи.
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

/** Состояние попытки привязки аккаунта Epic — как `EpicLoginStatus` в `@cg/rpc`. */
export const epicLoginStates = [
  "pending",
  "waiting",
  "done",
  "expired",
  "failed",
  "cancelled",
] as const;
export type EpicLoginState = (typeof epicLoginStates)[number];

/**
 * Попытка привязки аккаунта Epic (device code flow, экран «Подключить Epic
 * Games»): `userCode`/`verifyUrl` — код и адрес от Epic (`null`, пока код не
 * выдан — `pending`), `expiresAt` — срок действия кода у Epic, `reason` —
 * причина `failed`. У пользователя может быть несколько строк во времени
 * (прежние попытки не удаляются, терминальные просто перестают опрашиваться)
 * — индекс `(userId, createdAt)` для выборки последней.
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
 * Отзыв refresh-токена Epic (отвязка аккаунта, сброс админом, повторная
 * привязка другого аккаунта): запечатанный токен (`sealed`, тот же формат,
 * что `epic_accounts.sealed`) сохраняется здесь, чтобы Task 3 отозвал его у
 * Epic фоновым циклом — отзыв по сети не делаем синхронно в запросе игрока.
 * `userId` без внешнего ключа — пользователь к этому моменту мог быть уже
 * удалён (отвязка аккаунта не блокируется удалением пользователя). `retryAt`
 * — отзыв не повторять раньше этого момента (сеть/5xx/429 у Epic отложили
 * его на `SYNC_RETRY_AFTER`, задача 9, Fix round 1); `null` — можно забирать
 * в любой тик, как и до появления колонки.
 */
export const epicRevocations = pgTable("epic_revocations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull(),
  accountId: text("account_id").notNull(),
  sealed: text("sealed").notNull(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  retryAt: timestamptz("retry_at"),
});
