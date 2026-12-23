// Библиотека установленных игр каждого сервера, очередь установок и профили
// пользователей в RustFS.
import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { SteamLoginView } from "@cg/rpc";
import {
  installJobStates,
  installLibraries,
  installStages,
} from "@cg/rpc/literals";
import { games } from "./library";
import { user } from "./auth";
import { workers } from "./sessions";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Игра в библиотеке сервера (`LIBRARY_DIR/steamapps`): общей ФС между серверами
 * нет, строка есть ⇔ игра стоит на этом сервере. `deletingAt` — идёт удаление:
 * игра здесь не запускается и не ставится, строка живёт до итога агента
 * (`GameDeleted` удаляет, `GameDeleteFailed` снимает пометку и пишет `deleteError`;
 * новый запрос удаления очищает `deleteError` тем же `update`).
 * `egsCatalogBuild` (только EGS) — версия каталога, под которую ставилась копия:
 * Legendary ставит последнюю сборку Epic, она бывает новее каталога, поэтому
 * свежесть копии сверяется по этому полю, а не по `buildId`.
 */
export const gamestoreApps = pgTable(
  "gamestore_apps",
  {
    workerId: text("worker_id")
      .notNull()
      .references(() => workers.id),
    appId: integer("app_id")
      .notNull()
      .references(() => games.appId),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    buildId: text("build_id").notNull(),
    egsCatalogBuild: text("egs_catalog_build"),
    installedAt: timestamptz("installed_at").notNull().defaultNow(),
    deletingAt: timestamptz("deleting_at"),
    deleteError: text("delete_error"),
  },
  (t) => [
    primaryKey({ name: "gamestore_apps_pkey", columns: [t.workerId, t.appId] }),
  ],
);

export { installJobStates };
export type InstallJobState = (typeof installJobStates)[number];

export { installStages };
export type InstallStage = (typeof installStages)[number];

/**
 * Задача установки. `userId` — чьим Steam-клиентом качаем (нужен владелец игры).
 * `workerId` (сервер с ролью `gamestore`) выбирает планировщик, задача выдаётся только
 * агенту этого сервера;
 * `null` — старые задачи без сервера, не выдаются. Одна активная задача на
 * `(workerId, appId)`: сессии, ждущие ту же игру, присоединяются к ней.
 * `egsCatalogBuild` (только EGS) переносится в `gamestore_apps` итогом установки.
 * `library = 'shared'` — игра ставится в общую библиотеку облачных серверов: одна
 * активная такая задача на `appId` по всем серверам. `sharedSpaceBytes` — сколько места
 * просил агент, `sharedGrantedAt` — когда оркестратор разрешил копирование.
 */
export const installJobs = pgTable(
  "install_jobs",
  {
    id: text("id").primaryKey(),
    appId: integer("app_id")
      .notNull()
      .references(() => games.appId),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    state: text("state", { enum: installJobStates })
      .notNull()
      .default("queued"),
    workerId: text("worker_id").references(() => workers.id),
    egsCatalogBuild: text("egs_catalog_build"),
    library: text("library", { enum: installLibraries }),
    sharedSpaceBytes: bigint("shared_space_bytes", { mode: "number" }),
    sharedGrantedAt: timestamptz("shared_granted_at"),
    // null — агент об этапе не отчитался.
    stage: text("stage", { enum: installStages }),
    bytesDownloaded: bigint("bytes_downloaded", { mode: "number" }),
    bytesTotal: bigint("bytes_total", { mode: "number" }),
    error: text("error"),
    // `queued` проваливается сразу, `running` — по итогу агента после
    // CancelInstall (`InstallFinished` всё равно — `done`).
    cancelRequestedAt: timestamptz("cancel_requested_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("install_jobs_active_worker_app_idx")
      .on(t.workerId, t.appId)
      .where(sql`${t.state} in ('queued', 'running')`),
    uniqueIndex("install_jobs_active_shared_app_idx")
      .on(t.appId)
      .where(
        sql`${t.library} = 'shared' and ${t.state} in ('queued', 'running')`,
      ),
  ],
);

/** Как `sessionStageMarks`: пишется в транзакции перехода `stage`, только при реальной смене. */
export const installStageMarks = pgTable(
  "install_stage_marks",
  {
    jobId: text("job_id")
      .notNull()
      .references(() => installJobs.id, { onDelete: "cascade" }),
    stage: text("stage", { enum: installStages }).notNull(),
    at: timestamptz("at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.stage] }),
    index("install_stage_marks_stage_at_idx").on(t.stage, t.at.desc()),
  ],
);

/**
 * Облачный профиль (сохранения и настройки Steam) в `S3_BUCKET`, ключ
 * `profiles/<userId>/<uuid>.cgp`. `version` растёт на каждую принятую выгрузку
 * (`agent.profileCommit`);
 * выгрузка с устаревшей базовой версией отклоняется.
 */
export const profiles = pgTable("profiles", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  objectKey: text("object_key").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * Профили удалённых аккаунтов: api ставит строку в транзакции удаления, стирает объекты
 * оркестратор — ключи S3 есть только у него. `userId` без FK: пользователя уже нет. Строка
 * живёт и после `objectsDeletedAt`, пока копии на дисках серверов не устареют сами: сервер,
 * который был выключен, узнает об удалении при подключении.
 */
export const profileDeletions = pgTable("profile_deletions", {
  userId: text("user_id").primaryKey(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  retryAt: timestamptz("retry_at"),
  objectsDeletedAt: timestamptz("objects_deleted_at"),
});

export const steamLoginStates = [
  "pending",
  "waiting",
  "scanned",
  "done",
  "expired",
  "failed",
  "cancelled",
] as const;
export type SteamLoginState = (typeof steamLoginStates)[number];
// Шире контракта `SteamLoginView.status`: `pending` и `cancelled` — внутренние.
const steamLoginStatusInDb: SteamLoginView["status"] extends SteamLoginState
  ? true
  : never = true;
void steamLoginStatusInDb;

/**
 * Вход в Steam по QR: строку заводит api, QR-вход ведёт оркестратор (`qrUrl`,
 * исход), сайт опрашивает. Одна активная попытка на пользователя — прежнюю
 * нужно отменить; терминальные состояния не мешают.
 */
export const steamLogins = pgTable(
  "steam_logins",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    state: text("state", { enum: steamLoginStates })
      .notNull()
      .default("pending"),
    qrUrl: text("qr_url"),
    error: text("error"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("steam_logins_active_user_idx")
      .on(t.userId)
      .where(sql`${t.state} in ('pending', 'waiting', 'scanned')`),
  ],
);

/**
 * Требования игры к железу на слот; нет строки — «данных нет», «не важно» — ноль.
 * `updatedBy = null` — аккаунт админа удалён.
 */
export const gameRequirements = pgTable("game_requirements", {
  appId: integer("app_id")
    .primaryKey()
    .references(() => games.appId),
  minVramBytes: bigint("min_vram_bytes", { mode: "number" }).notNull(),
  minRamBytes: bigint("min_ram_bytes", { mode: "number" }).notNull(),
  minCpuThreads: integer("min_cpu_threads").notNull(),
  updatedBy: text("updated_by").references(() => user.id, {
    onDelete: "set null",
  }),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * Посеянный вход Steam: ждёт следующего запуска сессии или установки, переживает
 * перезапуск оркестратора. Секреты только в `sealed`: base64 `iv(12) ‖ tag(16) ‖
 * AES-256-GCM(JSON {accountName, refreshToken})` ключом `SEED_KEY`. `putAt`
 * сравнивается со сбросом входа админом; `expiresAt = putAt + SEED_TTL`.
 */
export const steamLoginSeeds = pgTable("steam_login_seeds", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  steamId: text("steam_id").notNull(),
  sealed: text("sealed").notNull(),
  putAt: timestamptz("put_at").notNull(),
  expiresAt: timestamptz("expires_at").notNull(),
});
