// Сессии облачного гейминга: воркеры, сессии, игровые отрезки (биллинг) и настройки.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { WorkerHardware, WorkerStats, WorkerVersions } from "@cg/rpc";
import {
  cloudServerStates,
  gameEnds,
  sessionStages,
  sessionStates,
} from "@cg/rpc/literals";
import { games } from "./library";
import { user } from "./auth";
import { installJobs } from "./gamestore";
import { sharedVersions } from "./sharedLibrary";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/** Класс воркера; `rank` — сила, больше — сильнее. Миграция заводит «Стандарт» (`rank = 1`). */
export const workerClasses = pgTable("worker_classes", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  rank: integer("rank").notNull().unique(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

/**
 * Регион для выбора по пингу. `position` — порядок в админке и запасной порядок
 * выбора, когда замер пинга не удался; задаёт админ, БД не переставляет.
 */
export const regions = pgTable("regions", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  position: integer("position").notNull().default(0),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

/** Активная сессия — не `ended`/`failed`. */
export { sessionStates };
export type SessionState = (typeof sessionStates)[number];

export { sessionStages };
export type SessionStage = (typeof sessionStages)[number];

/**
 * Воркер (GPU-хост). `id` — имя из конфига агента, не генерируется БД.
 * `roles`/`hardware`/`versions` — снимок из `agent.connect` при каждом подключении
 * (`null` — агент не прислал). `stats`/`statsAt` — последний `WorkerStats` (~5 с,
 * без истории). `draining` — не берёт новые сессии/установки, идущие не трогает.
 * `classId = null` — сессий не берёт, как `draining`. `regionId = null` — без
 * региона; размещение регион пока не учитывает.
 */
export const workers = pgTable("workers", {
  id: text("id").primaryKey(),
  publicIp: text("public_ip").notNull(),
  slots: integer("slots").notNull(),
  roles: text("roles").array().notNull().default([]),
  draining: boolean("draining").notNull().default(false),
  classId: uuid("class_id").references(() => workerClasses.id, {
    onDelete: "restrict",
  }),
  regionId: uuid("region_id").references(() => regions.id, {
    onDelete: "restrict",
  }),
  hardware: jsonb("hardware").$type<WorkerHardware | null>(),
  versions: jsonb("versions").$type<WorkerVersions | null>(),
  stats: jsonb("stats").$type<WorkerStats | null>(),
  statsAt: timestamptz("stats_at"),
  lastSeenAt: timestamptz("last_seen_at"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

/**
 * Учётные данные воркера. Одноразовый код подключения (`enrollCodeHash`, 24 ч)
 * скрипт установки меняет на постоянный токен (`tokenHash`). `revokedAt` —
 * оркестратор рвёт соединение; новый код выпускается отдельно. В базе только
 * `sha256Hex`-хэши, секрет в открытом виде не хранится.
 */
export const workerCredentials = pgTable("worker_credentials", {
  workerId: text("worker_id")
    .primaryKey()
    .references(() => workers.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").unique(),
  enrollCodeHash: text("enroll_code_hash").unique(),
  enrollExpiresAt: timestamptz("enroll_expires_at"),
  tokenIssuedAt: timestamptz("token_issued_at"),
  revokedAt: timestamptz("revoked_at"),
});

/**
 * Облачный сервер Selectel: `requested` (Selectel ещё не вызван) → `creating` →
 * `booting` (ACTIVE, ждём агента по одноразовому коду) → `ready` → `draining` →
 * `deleting` → `deleted` (строка остаётся для истории); `failed` — сбой на любом
 * шаге (`error`), дальше тоже удаление.
 */
export { cloudServerStates };
export type CloudServerState = (typeof cloudServerStates)[number];

/** Считаются в мин/макс автомасштабирования и в занятых воркерах (`cloudWorkerIds`). */
export const LIVE_CLOUD_STATES: ReadonlyArray<CloudServerState> = [
  "requested",
  "creating",
  "booting",
  "ready",
  "draining",
];

/**
 * Облачный GPU-сервер Selectel, ведёт `CloudScaler`. `workerId = null` — сервер
 * только запрошен, строки `workers` ещё нет. `osServerId`/`volumeId`/`floatingIpId`
 * появляются по мере создания. `imageId`/`flavorId` — снимок настроек: их правка
 * не трогает созданные серверы. Отметки `*At` — для таймаутов и истории.
 * `consoleReadAt`/`consoleDoneAt`: проба сети печатает `cg-net …` уже после
 * `ready`, поэтому консоль дочитывается (≤ раз в 30 с, ≤ 10 мин от `readyAt`)
 * до строки `cg-net done`.
 */
export const cloudServers = pgTable("cloud_servers", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  workerId: text("worker_id")
    .unique()
    .references(() => workers.id),
  state: text("state", { enum: cloudServerStates }).notNull(),
  osServerId: text("os_server_id"),
  volumeId: text("volume_id"),
  floatingIpId: text("floating_ip_id"),
  publicIp: text("public_ip"),
  imageId: text("image_id").notNull(),
  flavorId: text("flavor_id").notNull(),
  error: text("error"),
  deleteRequestedAt: timestamptz("delete_requested_at"),
  drainingAt: timestamptz("draining_at"),
  activeAt: timestamptz("active_at"),
  readyAt: timestamptz("ready_at"),
  consoleReadAt: timestamptz("console_read_at"),
  consoleDoneAt: timestamptz("console_done_at"),
  deletingAt: timestamptz("deleting_at"),
  deletedAt: timestamptz("deleted_at"),
  // Снимок настройки при создании: монтирует ли сервер общую библиотеку.
  sharedLibrary: boolean("shared_library").notNull().default(false),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

/**
 * Игровая сессия; `id` — uuid от приложения. Частичные уникальные индексы: одна
 * активная сессия на пользователя и один удерживаемый слот на воркере (по
 * `slot_released_at is null`, а не по состоянию: контейнер может жить после
 * `ended`/`failed`). Триггер из ручной миграции шлёт `pg_notify('session_changed',
 * id)` на INSERT и UPDATE state/state_since/stream_url/fail_reason/
 * stop_requested_at/worker_id/slot/ended_at/stage; heartbeat'ы и
 * slot_released_at — нет.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    appId: integer("app_id")
      .notNull()
      .references(() => games.appId),
    state: text("state", { enum: sessionStates }).notNull().default("queued"),
    workerId: text("worker_id").references(() => workers.id),
    slot: integer("slot"),
    // Не очищается после установки — последняя задача остаётся для истории.
    installJobId: text("install_job_id").references(() => installJobs.id),
    // Слот, где для сессии качается игра; после установки она запускается на нём.
    // Действует, пока сессия `queued`/`installing` (`activeReservation`): концом
    // сессии гаснет сам, колонки обнуляет только размещение на резерве.
    reservedWorkerId: text("reserved_worker_id").references(() => workers.id),
    reservedSlot: integer("reserved_slot"),
    // null — агент ещё не отчитался или сессия уже дальше этапов запуска.
    stage: text("stage", { enum: sessionStages }),
    // Внутренний адрес Selkies в сети cg-sessions, напр. http://cg-session-<id>:8080.
    streamUrl: text("stream_url"),
    failReason: text("fail_reason"),
    clientSeenAt: timestamptz("client_seen_at"),
    lastInputAt: timestamptz("last_input_at"),
    agentSeenAt: timestamptz("agent_seen_at"),
    stopRequestedAt: timestamptz("stop_requested_at"),
    stateSince: timestamptz("state_since").notNull().defaultNow(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    endedAt: timestamptz("ended_at"),
    // `null` — слот может быть занят даже при `ended`/`failed`: агент ещё не
    // отчитался о выгрузке контейнера. Пишут `SessionRepo.releaseSlot` (отчёт
    // `Stopped`/`Failed`) и `releaseStaleSlots` (сверка при переподключении агента).
    slotReleasedAt: timestamptz("slot_released_at"),
    // Снимок тарифа при постановке в очередь, позже не пересчитывается.
    // `queuePosition`/`queueTotal`/`queueEtaMinutes`: `null` — не в очереди или
    // оценка ещё не считалась.
    queuePriority: integer("queue_priority").notNull().default(0),
    queuePosition: integer("queue_position"),
    queueTotal: integer("queue_total"),
    queueEtaMinutes: integer("queue_eta_minutes"),
    // Самый ранний `createdAt` поднимающегося облачного сервера, пока облако включено
    // и сессия ждёт Steam-игру (пишет `QueueSnapshot.refreshQueue`); на экране
    // загрузки — своя строка вместо оценки очереди.
    queueCloudSince: timestamptz("queue_cloud_since"),
    // Окно предупреждения перед остановкой по лимиту: при первом остатке < 2 мин
    // ставится `now + max(остаток, 2 мин)`, раньше сессия не останавливается, даже
    // если остаток разом ушёл в ноль. `null`, когда остаток снова ≥ 2 мин.
    limitGraceUntil: timestamptz("limit_grace_until"),
    // Токен владельца для защищённого режима Selkies; `null` — старые сессии без
    // защищённого режима и «Поделиться».
    streamToken: text("stream_token"),
    // Код ссылки `/w/<код>`; `null` — ссылки нет.
    shareCode: text("share_code").unique(),
    // Растёт при любой смене таблицы доступа Selkies; оркестратор слушает
    // `session_access_changed`.
    accessVersion: integer("access_version").notNull().default(0),
    // Подтверждённая агентом версия; `null` — неизвестно, таблицу нужно отправить.
    accessAppliedVersion: integer("access_applied_version"),
    // Пишет оркестратор по отчёту агента, не api; решает `canShare` и прокси.
    streamProtected: boolean("stream_protected").notNull().default(false),
    // Окно клиента Steam: `Title`/`Since` — текущее (`null` — нет). `Last` не
    // очищается при уходе окна: он поднимает таймаут запуска до потолка и
    // подписывает лог таймаута, даже если агент последним отчитался об уходе окна.
    steamDialogTitle: text("steam_dialog_title"),
    steamDialogSince: timestamptz("steam_dialog_since"),
    steamDialogLast: text("steam_dialog_last"),
    // Пишет оркестратор по метке образа, не api; `false` у старых образов —
    // клавиатуру держит только `mkControl`.
    streamSharedKeyboard: boolean("stream_shared_keyboard")
      .notNull()
      .default(false),
    // Версия общей библиотеки, с которой запущена игра; `null` — локальная копия.
    // По ней считаются занятость версии и последний запуск для вытеснения.
    sharedVersionId: text("shared_version_id").references(
      () => sharedVersions.id,
      { onDelete: "set null" },
    ),
  },
  (t) => [
    uniqueIndex("sessions_active_user_idx")
      .on(t.userId)
      .where(sql`${t.state} not in ('ended', 'failed')`),
    uniqueIndex("sessions_held_worker_slot_idx")
      .on(t.workerId, t.slot)
      .where(sql`${t.slotReleasedAt} is null`),
    // Условие обязано совпадать с `activeReservation` (`cloud.ts`).
    uniqueIndex("sessions_reserved_worker_slot_idx")
      .on(t.reservedWorkerId, t.reservedSlot)
      .where(
        sql`${t.reservedWorkerId} is not null and ${t.state} in ('queued', 'installing')`,
      ),
    index("sessions_queue_idx").on(
      t.state,
      t.queuePriority.desc(),
      t.createdAt,
    ),
    index("sessions_shared_version_idx").on(t.sharedVersionId, t.createdAt),
  ],
);

/**
 * Гость по ссылке на сессию. `id` — uuid из cookie `cg_guest`, `secretHash` —
 * sha256 секрета оттуда же. `slot` 2–4 или `null` (только смотрит); индексы не
 * считают выгнанных, их место можно отдать. `mkControl` (клавиатура и мышь) —
 * не больше одного на сессию; `kbControl` (только клавиатура) — у скольких
 * угодно. `mkControl` подразумевает клавиатуру и без `kbControl`. `streamToken` —
 * токен Selkies гостя (роль `viewer`). `lastSeenAt` — heartbeat
 * (`share.guestHeartbeat`, раз в 5 с), `null` — ещё не было.
 */
export const sessionGuests = pgTable(
  "session_guests",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    secretHash: text("secret_hash").notNull(),
    streamToken: text("stream_token").notNull().unique(),
    /** Один человек в разных сессиях (`friendKeyOf` в api `share/ShareGuest.ts`); в id не разворачивается. */
    friendKey: text("friend_key"),
    slot: integer("slot"),
    mkControl: boolean("mk_control").notNull().default(false),
    kbControl: boolean("kb_control").notNull().default(false),
    joinedAt: timestamptz("joined_at").notNull().defaultNow(),
    lastSeenAt: timestamptz("last_seen_at"),
    kickedAt: timestamptz("kicked_at"),
  },
  (t) => [
    uniqueIndex("session_guests_slot_idx")
      .on(t.sessionId, t.slot)
      .where(sql`${t.slot} is not null and ${t.kickedAt} is null`),
    uniqueIndex("session_guests_mk_idx")
      .on(t.sessionId)
      .where(sql`${t.mkControl} and ${t.kickedAt} is null`),
    index("session_guests_session_idx").on(t.sessionId),
    check(
      "session_guests_slot_range",
      sql`${t.slot} is null or (${t.slot} >= 2 and ${t.slot} <= 4)`,
    ),
  ],
);

/**
 * Начало этапа запуска — для статистики длительности этапов на экране загрузки.
 * Пишется в одной транзакции с переходом `stage` и только при реальной смене.
 * `at` — время оркестратора на момент отчёта, а не вставки строки.
 */
export const sessionStageMarks = pgTable(
  "session_stage_marks",
  {
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    stage: text("stage", { enum: sessionStages }).notNull(),
    at: timestamptz("at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.stage] }),
    index("session_stage_marks_stage_at_idx").on(t.stage, t.at.desc()),
  ],
);

// Каждая смена `sessions.state`, с повторами — для статистики «Запуски» в админке. Пишет
// триггер `session_state_mark()` (миграция session_state_marks_trigger), а не код: состояние
// меняют несколько мест, и ни одно не должно забыть отметку.
export const sessionStateMarks = pgTable(
  "session_state_marks",
  {
    id: serial("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    state: text("state", { enum: sessionStates }).notNull(),
    at: timestamptz("at").notNull(),
  },
  (t) => [index("session_state_marks_session_at_idx").on(t.sessionId, t.at)],
);

/**
 * Отрезок игрового времени для биллинга. `endedAt` при открытии равен
 * `startedAt` и продлевается heartbeat'ом; `billable = false` — ожидание, запуск
 * или простой. Не более одного открытого отрезка на сессию.
 */
export const playSegments = pgTable(
  "play_segments",
  {
    id: serial("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    appId: integer("app_id")
      .notNull()
      .references(() => games.appId),
    startedAt: timestamptz("started_at").notNull().defaultNow(),
    endedAt: timestamptz("ended_at").notNull().defaultNow(),
    billable: boolean("billable").notNull(),
    open: boolean("open").notNull().default(true),
  },
  (t) => [
    uniqueIndex("play_segments_open_session_idx")
      .on(t.sessionId)
      .where(sql`${t.open} = true`),
    // Индекс для `previousPlayedAt`, который перечитывается каждым `session.watch`.
    index("play_segments_user_ended_idx").on(t.userId, t.endedAt),
  ],
);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/** `StreamSettings` пользователя, общие для всех его устройств. */
export const userStreamSettings = pgTable("user_stream_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  value: jsonb("value").notNull(),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/** `null` в `game_end` — сессия ещё не закончилась. */
export { gameEnds };
export type GameEnd = (typeof gameEnds)[number];

/**
 * Замеры сессии, upsert оркестратора по `SessionMetrics`. `appId`/`workerId`/
 * `gpuName`/`workerClassId`/`slots` — копии на момент сессии, без FK: переживают
 * смену воркера, класса, игры. `null` в пиках — замер не удался.
 */
export const sessionMetrics = pgTable("session_metrics", {
  sessionId: text("session_id")
    .primaryKey()
    .references(() => sessions.id, { onDelete: "cascade" }),
  appId: integer("app_id").notNull(),
  workerId: text("worker_id").notNull(),
  gpuName: text("gpu_name").notNull(),
  workerClassId: uuid("worker_class_id"),
  slots: integer("slots").notNull(),
  gameSeconds: integer("game_seconds").notNull(),
  peakVramBytes: bigint("peak_vram_bytes", { mode: "number" }),
  peakRamBytes: bigint("peak_ram_bytes", { mode: "number" }),
  cpuCoresP95: real("cpu_cores_p95"),
  gpuUtilP95: real("gpu_util_p95"),
  vramSource: text("vram_source").notNull(),
  gameEnd: text("game_end", { enum: gameEnds }),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
