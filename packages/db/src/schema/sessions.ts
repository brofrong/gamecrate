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
import { games } from "./library";
import { user } from "./auth";
import { installJobs } from "./gamestore";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Класс воркера («Стандарт», «Быстрое», …) — упорядочен по силе (`rank`,
 * больше — сильнее); основа будущих тарифов (спека §1.1, §2.4). Миграция
 * заводит класс «Стандарт» (`rank = 1`) и назначает его всем существующим
 * воркерам.
 */
export const workerClasses = pgTable("worker_classes", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  rank: integer("rank").notNull().unique(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

/**
 * Регион игровых серверов («Питер», «Москва») с коротким кодом (`spb`,
 * `msk`) для выбора по пингу (спека §6). `position` — порядок в админке и
 * запасной порядок выбора, когда замер пинга не удался; задаётся админом,
 * БД сама не переставляет.
 */
export const regions = pgTable("regions", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  position: integer("position").notNull().default(0),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

/** Состояния сессии (точные строки по спеке). Активная сессия — не `ended`/`failed`. */
export const sessionStates = [
  "queued",
  "installing",
  "starting",
  "playing",
  "idle_warning",
  "disconnected",
  "stopping",
  "ended",
  "failed",
] as const;
export type SessionState = (typeof sessionStates)[number];

/**
 * Этапы запуска контейнера сессии до появления игрового окна (экран загрузки),
 * см. `SessionStage` в `@cg/rpc`.
 */
export const sessionStages = [
  "computer",
  "steam",
  "login",
  "prepare",
  "loading",
  "visible",
] as const;
export type SessionStage = (typeof sessionStages)[number];

/**
 * Воркер (GPU-хост). `id` — имя воркера из конфига агента, не генерируется БД.
 * `roles`/`hardware`/`versions` — снимок из `agent.connect` (хаб пишет при
 * каждом подключении; `hardware`/`versions` — `null`, если агент их не
 * прислал). `stats`/`statsAt` — последний отчёт `WorkerStats` (раз в ~5 с,
 * без истории); `statsAt is null` — отчёта ещё не было. `draining` — воркер
 * не берёт новые сессии/установки (`Scheduler.placeOne`, `InstallRepo.claimNext`),
 * уже идущие не трогает — админка (Task 4/часть 2). `classId` — класс воркера
 * (спека §1.1); `null` — воркер без класса сессий не берёт, как `draining`.
 * `regionId` — регион воркера (спека §6); `null` — воркер ещё не привязан к
 * региону. В первой части размещение регион не учитывает (сессии берёт и
 * сервер без региона); выбор региона и фильтр по нему — вторая часть.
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
 * Учётные данные сервера (спека §3): по одной строке на воркер, заводит
 * админка вместе с записью `workers` (Task 2 — RPC админки). Одноразовый код
 * подключения (`enrollCodeHash`, живёт 24 часа — `enrollExpiresAt`) скрипт
 * установки меняет на постоянный токен (`tokenHash`, `tokenIssuedAt`);
 * оркестратор сверяет `Authorization: Bearer` с хэшем токена и `workerId` —
 * с владельцем (Task 3 — аутентификация агента). `revokedAt` — админ отозвал
 * токен, оркестратор рвёт соединение этого воркера; новый код подключения
 * выпускается отдельно. Хэши — `sha256Hex` (`workerTokens.ts`), секрет в
 * базе не хранится в открытом виде.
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
 * Состояния облачного сервера Selectel (план «Автомасштабирование»,
 * совпадают с `CloudServerState` в `@cg/rpc`): `requested` (запись создана,
 * Selectel ещё не вызван) → `creating` (сервер заказан) → `booting` (сервер
 * ACTIVE, ждём подключения агента по одноразовому коду) → `ready` (агент
 * подключился, `workerId` привязан) → `draining` (помечен на удаление, новые
 * сессии/установки не берёт) → `deleting` (идёт удаление сервера/диска/IP в
 * Selectel) → `deleted` (удалён, строка остаётся для истории); `failed` —
 * сбой на любом шаге (причина — `error`), дальше тоже удаление.
 */
export const cloudServerStates = [
  "requested",
  "creating",
  "booting",
  "ready",
  "draining",
  "deleting",
  "deleted",
  "failed",
] as const;
export type CloudServerState = (typeof cloudServerStates)[number];

/**
 * «Живые» состояния облачного сервера — считаются в счёте мин/макс облачных
 * серверов цикла автомасштабирования и в множестве занятых воркеров
 * (`cloudWorkerIds`); `deleting`/`deleted`/`failed` — уже не живой (на
 * удалении, удалён или в сбое, в обоих случаях место не считаем).
 */
export const LIVE_CLOUD_STATES: ReadonlyArray<CloudServerState> = [
  "requested",
  "creating",
  "booting",
  "ready",
  "draining",
];

/**
 * Облачный GPU-сервер Selectel (план «Автомасштабирование»): заводит и
 * удаляет цикл автомасштабирования (`CloudScaler`) по настройкам облака
 * (`CloudSettings`, `@cg/rpc`). `workerId` — строка `workers`, с которой
 * связан сервер (`enrollCloudWorker` заводит обе одной операцией); `null` —
 * сервер только запрошен, строки `workers` для него ещё нет. `osServerId`/
 * `volumeId`/`floatingIpId` — id объектов в Selectel (сервер, диск,
 * плавающий IP), появляются по мере создания; `publicIp` — привязанный
 * плавающий IP. `imageId`/`flavorId` — образ и флейвор, с которыми создан
 * (снимок настроек на момент создания — последующая правка настроек не
 * трогает уже созданные серверы). `error` — причина `failed`. Отметки
 * времени по состояниям (`deleteRequestedAt` — запрошено удаление,
 * `drainingAt`/`readyAt`/`deletingAt`/`deletedAt` — вход в состояние,
 * `activeAt` — сервер стал ACTIVE у Selectel, переход в `booting`) — для
 * таймаутов (`activeTimeoutMinutes`/`enrollTimeoutMinutes`) и истории.
 * `consoleReadAt`/`consoleDoneAt` (Task 2 плана «Окна Steam при запуске»):
 * сетевая проба (`netProbe`, `userData.ts`) печатает строки `cg-net …` в
 * консоль уже после того, как агент подключился и сервер стал `ready` —
 * `CloudScaler` дочитывает консоль и после этого состояния, не чаще раза в
 * 30 с и не дольше 10 мин от `readyAt`, пока не увидит финальную строку
 * `cg-net done` (`consoleDoneAt` — когда увидел, дальше не читает).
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
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

/**
 * Игровая сессия. `id` — uuid, генерируется приложением. Частичные уникальные
 * индексы гарантируют: одна активная сессия на пользователя, один удерживаемый
 * слот на воркере (`slot_released_at is null` — слот ещё не выпущен, см.
 * `slotReleasedAt`; не то же самое, что активное состояние строки, — контейнер
 * может работать и после того, как сессия стала `ended`/`failed`). Триггеры на
 * `session_changed_notify` (ручные миграции) шлют `pg_notify('session_changed',
 * NEW.id)` при INSERT и при UPDATE, который меняет
 * state/state_since/stream_url/fail_reason/stop_requested_at/worker_id/
 * slot/ended_at/stage; heartbeat'ы (client_seen_at, last_input_at, agent_seen_at)
 * и slot_released_at — нет (выпуск слота сайту не виден).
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
    // Активная задача установки игры в `installing` (Task 5); id не очищается
    // после установки — последняя задача сессии остаётся для истории.
    installJobId: text("install_job_id").references(() => installJobs.id),
    // Резерв места под установку (спека 2026-12-02 «Скачивание на свободный
    // сервер»): слот `reservedSlot` сервера `reservedWorkerId`, где для сессии
    // качается игра; после установки сессия запускается на нём, другим
    // сессиям планировщик его не отдаёт. Действует, пока сессия `queued`/
    // `installing` (`activeReservation` в `cloud.ts`); концом сессии гаснет
    // сам — колонки не чистятся, размещение на резерве их обнуляет.
    reservedWorkerId: text("reserved_worker_id").references(() => workers.id),
    reservedSlot: integer("reserved_slot"),
    // Этап запуска до появления игрового окна (экран загрузки, Task 2); null —
    // агент о нём ещё не отчитался или сессия уже дальше stage'ей.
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
    // Контейнер на воркере остановлен и слот свободен: `null` — слот
    // может быть занят, даже если `state` уже `ended`/`failed` (агент мог ещё
    // не отчитаться о выгрузке контейнера). Выставляется `SessionRepo.releaseSlot`
    // (отчёт `Stopped`/`Failed` владеющего воркера) и `releaseStaleSlots`
    // (сверка при переподключении агента).
    slotReleasedAt: timestamptz("slot_released_at"),
    // Приоритет очереди (спека §2) — снимок тарифа пользователя на момент
    // постановки в очередь (тариф мог поменяться позже, сессия приоритет не
    // пересчитывает). `queuePosition`/`queueTotal`/`queueEtaMinutes` —
    // последний отчёт планировщика очереди (Task 6+); `null` — сессия не в
    // очереди или оценка ещё не считалась.
    queuePriority: integer("queue_priority").notNull().default(0),
    queuePosition: integer("queue_position"),
    queueTotal: integer("queue_total"),
    queueEtaMinutes: integer("queue_eta_minutes"),
    // Облачный сервер поднимается прямо сейчас (план «Автомасштабирование», задача 10
    // «Запускаем для вас сервер»): самый ранний `createdAt` строки `cloud_servers` в
    // `requested`/`creating`/`booting`, если такая есть, облако включено и сессия ждёт
    // Steam-игру (`QueueSnapshot.refreshQueue`); иначе `null`. Отдельно от `queueEtaMinutes` —
    // своя строка на экране загрузки вместо обычной оценки очереди.
    queueCloudSince: timestamptz("queue_cloud_since"),
    // Минимальное окно предупреждения перед остановкой по лимиту тарифа (спека §4):
    // оркестратор ставит `now + max(остаток, 2 мин)`, когда впервые видит остаток
    // меньше 2 минут, и не останавливает сессию раньше этого момента, даже если
    // остаток разом ушёл в ноль (истекла выдача тарифа, админ урезал лимит).
    // Сбрасывается в `null`, когда остаток снова не меньше 2 минут (пополнение).
    limitGraceUntil: timestamptz("limit_grace_until"),
    // Ссылка на сессию (спека «Ссылка на сессию» §1–2): токен владельца для
    // защищённого режима Selkies, создаёт api при `session.start`; `null` —
    // сессии до выкладки (без защищённого режима и кнопки «Поделиться»).
    streamToken: text("stream_token"),
    // Код действующей ссылки `/w/<код>`; `null` — ссылки нет (не создана или
    // отозвана `share.revoke`).
    shareCode: text("share_code").unique(),
    // Растёт при любой смене таблицы доступа Selkies (ссылка, гость вошёл/
    // выгнан, права); слушает оркестратор (`session_access_changed`).
    accessVersion: integer("access_version").notNull().default(0),
    // Какую версию `accessVersion` подтвердил агент (`StreamAccessApplied`);
    // `null` — неизвестно, таблицу нужно отправить.
    accessAppliedVersion: integer("access_applied_version"),
    // Стрим сессии реально в защищённом режиме Selkies — пишет оркестратор по
    // отчёту агента (`StreamReady.protected`), не api. Решает `canShare` и
    // правило прокси «Bearer владельцу или как раньше».
    streamProtected: boolean("stream_protected").notNull().default(false),
    // Окно клиента Steam в контейнере сессии (план «Окна Steam при запуске»,
    // `SessionRepo.setSteamDialog`): `steamDialogTitle` — текущее окно,
    // `null` — его сейчас нет; `steamDialogSince` — когда текущее окно
    // появилось (`null` вместе с `steamDialogTitle`); `steamDialogLast` —
    // заголовок последнего увиденного за этот запуск окна, не очищается,
    // когда окно пропадает (поднимает таймаут запуска и подписывает лог
    // таймаута, даже если агент успел отчитаться об уходе окна последним).
    steamDialogTitle: text("steam_dialog_title"),
    steamDialogSince: timestamptz("steam_dialog_since"),
    steamDialogLast: text("steam_dialog_last"),
    // Контейнер сессии несёт образную метку общей клавиатуры (задача 1
    // «общая клавиатура», `StreamReady.sharedKeyboard`) — пишет оркестратор
    // по отчёту агента, не api; `false` по умолчанию и у сессий до выкладки
    // этой задачи (старый образ без метки, клавиатуру держит только
    // `mkControl`).
    streamSharedKeyboard: boolean("stream_shared_keyboard")
      .notNull()
      .default(false),
  },
  (t) => [
    uniqueIndex("sessions_active_user_idx")
      .on(t.userId)
      .where(sql`${t.state} not in ('ended', 'failed')`),
    uniqueIndex("sessions_held_worker_slot_idx")
      .on(t.workerId, t.slot)
      .where(sql`${t.slotReleasedAt} is null`),
    // Один активный резерв на слот сервера; условие — то же, что
    // `activeReservation` (`cloud.ts`).
    uniqueIndex("sessions_reserved_worker_slot_idx")
      .on(t.reservedWorkerId, t.reservedSlot)
      .where(
        sql`${t.reservedWorkerId} is not null and ${t.state} in ('queued', 'installing')`,
      ),
    // Порядок очереди: сначала приоритет тарифа (выше — раньше), затем
    // время постановки (планировщик очереди, Task 6+).
    index("sessions_queue_idx").on(
      t.state,
      t.queuePriority.desc(),
      t.createdAt,
    ),
  ],
);

/**
 * Гость, вошедший по ссылке на сессию (спека «Ссылка на сессию» §2, §4).
 * `id` — uuid из cookie `cg_guest`. `secretHash` — sha256 секрета из той же
 * cookie (секрет сам в базе не хранится). `streamToken` — токен Selkies
 * этого гостя (роль `viewer`), выдаётся при входе. `slot` — его место 2–4
 * или `null` (только смотрит); частичный уникальный индекс не считает
 * выгнанных (`kickedAt`), так что их место можно отдать следующему. `mkControl`
 * — у него клавиатура и мышь; не больше одного не выгнанного гостя на
 * сессию (частичный уникальный индекс). `kbControl` — доступ к клавиатуре
 * без мыши (задача 1 «общая клавиатура»): в отличие от `mkControl`, его
 * может держать сразу несколько не выгнанных гостей одновременно, своего
 * уникального индекса нет. `mkControl` подразумевает клавиатуру и без этого
 * флага (таблица доступа Selkies, `StreamAccess.accessTable`). `joinedAt` — вход по ссылке,
 * `lastSeenAt` — heartbeat (`share.guestHeartbeat`, раз в 5 с; `null` —
 * ещё не было), `kickedAt` — владелец отключил (`null` — не выгнан).
 * Удаление сессии удаляет её гостей (`onDelete: "cascade"`).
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
 * Отметка начала каждого этапа запуска сессии (`sessions.stage`,
 * `SessionRepo.setStage`) — для статистики «сколько обычно занимает этап» на
 * экране загрузки (Task 4). Одна отметка на сессию и этап (PK); пишется
 * оркестратором в той же транзакции, что и переход `stage`, и только когда
 * тот реально сменился (`forwardOnly` + `returning` в `setStage`). `at` —
 * момент оркестратора на момент отчёта (`DateTime.nowAsDate`), а не время
 * вставки строки.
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

/**
 * Отрезок игрового времени для биллинга. `endedAt` при открытии равен
 * `startedAt` и продлевается heartbeat'ом; `billable` — отрезок считается
 * игровым временем (не ожиданием/запуском/простоем без возврата). Не более
 * одного открытого (`open = true`) отрезка на сессию — частичный уникальный индекс.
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
    // Когда игрок играл в последний раз (`SessionView.previousPlayedAt`, перечитывается
    // каждым `session.watch`) — без полного прохода по отрезкам всех игроков.
    index("play_segments_user_ended_idx").on(t.userId, t.endedAt),
  ],
);

/** Настройки приложения в виде JSON по ключу (сейчас — только `"session"`). */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * Настройки стрима каждого пользователя (качество, битрейт, разрешение, отладка,
 * «меню уже открывали» — `StreamSettings` в `@cg/rpc`, спека §4): следующая игра на
 * любом устройстве открывается с ними. Отдельная таблица, не колонки `user`.
 */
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

/** Чем закончилась игра (спека §4.2); `null` — сессия ещё не закончилась. */
export const gameEnds = [
  "quit",
  "crash",
  "error",
  "stopped",
  "unknown",
] as const;
export type GameEnd = (typeof gameEnds)[number];

/**
 * Замеры сессии (спека §1.3, §4): одна строка на сессию, пишет оркестратор по
 * отчёту агента `SessionMetrics` (upsert). `appId`/`workerId`/`gpuName`/
 * `workerClassId`/`slots` — снимок на момент сессии (копии для выборок и для
 * истории, если воркер/класс/игра поменяются позже). `null` в пиковых
 * ресурсах — замер не удался.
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
