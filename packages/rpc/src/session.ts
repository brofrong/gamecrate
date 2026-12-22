import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";
import { installStages, sessionStages, sessionStates } from "./literals";
import { GameFrames, MAX_STREAM_POINTS, StreamPoint } from "./streamHealth";

/** Тот же список — колонка `sessions.state`. Активная сессия — не `ended`/`failed`. */
export const SessionState = Schema.Literals(sessionStates);
export type SessionState = typeof SessionState.Type;

export const isTerminalSessionState = (state: SessionState): boolean =>
  state === "ended" || state === "failed";

/** При `stopRequested` состояние может быть ещё `playing`/`idle_warning`/…. */
export const isFinishing = (view: SessionView): boolean =>
  view.stopRequested || view.state === "stopping";

/**
 * Этапы запуска до окна игры: `computer` — контейнер и профиль, `steam` — старт клиента,
 * `login`, `prepare` — от процесса игры до её exe (Linux-среда и Proton), `loading` — от
 * exe до окна; `visible` — конец этапов.
 */
export const SessionStage = Schema.Literals(sessionStages);
export type SessionStage = typeof SessionStage.Type;

/**
 * Этапы установки: `library` — Steam вошёл, но размера загрузки ещё нет; `components` —
 * Steam Linux Runtime и Proton до игры, процент — по их байтам; `moving` — перенос в
 * библиотеку.
 */
export const InstallStage = Schema.Literals(installStages);
export type InstallStage = typeof InstallStage.Type;

const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * По отметкам `session_stage_marks`/`install_stage_marks`, время в ISO 8601; `endedAt` —
 * следующая отметка, у текущего этапа null. `normMs` — медиана замеров этой игры (от 5),
 * иначе всех игр (от 5), иначе null и сайт берёт свою; у `downloading` нормы нет.
 */
export const StageTiming = Schema.Struct({
  stage: Schema.String,
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  normMs: Schema.NullOr(NonNegativeInt),
});
export type StageTiming = typeof StageTiming.Type;

/**
 * `serverNow` (ISO 8601) — сайт считает прошедшее время по нему с поправкой на свои часы.
 * `install` — только в `installing`. `launchNormMs` — `computer` → `visible`, по правилу `normMs`.
 */
export const SessionTiming = Schema.Struct({
  serverNow: Schema.String,
  launch: Schema.Array(StageTiming),
  install: Schema.Array(StageTiming),
  launchNormMs: Schema.NullOr(NonNegativeInt),
});
export type SessionTiming = typeof SessionTiming.Type;

/**
 * `ordering` — Selectel выделяет машину (`requested`/`creating`), `booting` — загрузка и
 * подключение.
 */
export const CloudStage = Schema.Literals(["ordering", "booting"]);
export type CloudStage = typeof CloudStage.Type;

/**
 * `position`/`total` — по приоритету тарифа; `etaMinutes` — целые минуты, `null` — не
 * оценить (округляет сайт). `cloudStartingSince` — ISO 8601 начала подъёма облачного
 * сервера для этой сессии (`sessions.queue_cloud_since`), `null` — облако не поднимает.
 * `cloudStage: null` — вместе с `cloudStartingSince: null` или когда поднимающегося
 * сервера уже нет.
 */
export const SessionQueue = Schema.Struct({
  position: Schema.Int,
  total: Schema.Int,
  etaMinutes: Schema.NullOr(Schema.Int),
  cloudStartingSince: Schema.NullOr(Schema.String),
  cloudStage: Schema.NullOr(CloudStage),
});
export type SessionQueue = typeof SessionQueue.Type;

/** Срок остановки по лимиту тарифа: `deadline` — ISO 8601, `reason` — сработавший первым. */
export const SessionLimitView = Schema.Struct({
  deadline: Schema.String,
  reason: Schema.Literals(["minutes", "session_length"]),
});
export type SessionLimitView = typeof SessionLimitView.Type;

/**
 * Время — ISO 8601. Поля, привязанные к состоянию, вне него null:
 * - `streamReady` — стрим открывается по `/stream/<id>/`.
 * - `idleDeadline` — только в `idle_warning`; `installPercent` — только в `installing`.
 * - `hadInstall` — экран загрузки может показать этапы установки, а не только запуска.
 * - `timing: null` — уже не экран загрузки (`visible` или терминальное состояние).
 * - `playedSeconds` — сумма billable-отрезков, открытый — до текущего момента.
 * - `previousPlayedAt` — конец последнего игрового отрезка в других сессиях; по нему сайт
 *   повторяет обучение полному экрану после перерыва.
 * - `queue` — только в `queued` и после расчёта `sessions.queue_position`.
 * - `limit` — только в `playing`/`idle_warning` и если у тарифа есть лимиты.
 * - `stopRequested` — есть `stop_requested_at`; сессия ещё может быть активна, оркестратор
 *   остановит её тиком.
 * - `installExpected` — `queued`, своей задачи установки нет и игра не `Ready`: экран
 *   может сразу показать установку. У своих игр всегда `false`.
 * - `streamToken` — только при `sessions.stream_protected`, даже если токен в колонке есть.
 *   Чужой `SessionView` api не отдаёт вовсе, так что токен видит только владелец.
 * - `steamDialog` — модальное окно Steam ждёт ответа; только в `starting`. `since` — ISO 8601.
 */
export const SessionView = Schema.Struct({
  id: Schema.String,
  appId: Schema.Int,
  gameName: Schema.String,
  state: SessionState,
  streamReady: Schema.Boolean,
  failReason: Schema.NullOr(Schema.String),
  idleDeadline: Schema.NullOr(Schema.String),
  installPercent: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  ),
  stage: Schema.NullOr(SessionStage),
  installStage: Schema.NullOr(InstallStage),
  hadInstall: Schema.Boolean,
  timing: Schema.NullOr(SessionTiming),
  playedSeconds: NonNegativeInt,
  previousPlayedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  queue: Schema.NullOr(SessionQueue),
  limit: Schema.NullOr(SessionLimitView),
  stopRequested: Schema.Boolean,
  installExpected: Schema.Boolean,
  streamToken: Schema.NullOr(Schema.String),
  steamDialog: Schema.NullOr(
    Schema.Struct({ title: Schema.String, since: Schema.String }),
  ),
});
export type SessionView = typeof SessionView.Type;

export class GameNotOwned extends Schema.TaggedError<GameNotOwned>()(
  "GameNotOwned",
  { appId: Schema.Int },
) {}

export const accessDeniedReason = "Доступ закрыт";

/** `user.blocked_at` задан. */
export class AccessDenied extends Schema.TaggedError<AccessDenied>()(
  "AccessDenied",
  {},
) {}

export const noServerReason = "Сейчас нет подходящего сервера";

/** Нет воркера, который годится этой игре для пользователя. */
export class NoServer extends Schema.TaggedError<NoServer>()("NoServer", {}) {}

export const noMinutesReason = "Часы закончились";

export class NoMinutes extends Schema.TaggedError<NoMinutes>()(
  "NoMinutes",
  {},
) {}

/** Админ удалил игру «Из ящика», пока сессия ждала в очереди. */
export const ownGameDeletedReason = "Игра удалена";

/** `reason` — один из текстов `egs.ts`, игрок видит его как есть. */
export class EpicUnavailable extends Schema.TaggedError<EpicUnavailable>()(
  "EpicUnavailable",
  { reason: Schema.String },
) {}

/** Сессии нет или она чужая: существование чужих сессий не раскрывается. */
export class SessionNotFound extends Schema.TaggedError<SessionNotFound>()(
  "SessionNotFound",
  { sessionId: Schema.String },
) {}

/** Окно X11: `id` — десятичный номер, `title` может быть пустым. */
export const SessionWindowId = Schema.String.check(
  Schema.isPattern(/^[0-9]{1,10}$/),
);

/** `active` — окно, которое сейчас видно в стриме; активного может не быть. */
export const SessionWindow = Schema.Struct({
  id: SessionWindowId,
  title: Schema.String,
  active: Schema.Boolean,
});
export type SessionWindow = typeof SessionWindow.Type;

/** Сервер не ответил: стрим не готов, старый агент или образ сессии, завис X11. */
export class WindowsUnavailable extends Schema.TaggedError<WindowsUnavailable>()(
  "WindowsUnavailable",
  {},
) {}

const sessionIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Проверять до запроса к БД: например, `\0` в тексте — ошибка Postgres. */
export const isSessionId = (id: string): boolean => sessionIdPattern.test(id);

/** Больший `inputAgeMs` в heartbeat приравнивается к нему. */
export const maxInputAgeMs = 24 * 60 * 60 * 1000;

const SessionId = Schema.Struct({ sessionId: Schema.String });

/**
 * - `session.start` при уже активной сессии возвращает её (любой игры, даже без минут).
 * - `session.watch` — сразу текущее, затем при изменении и не реже раза в 5 с, пока
 *   растёт `playedSeconds`; завершается после терминального состояния.
 * - `session.watchActive` — то же для активной сессии (или `null`), не завершается.
 * - `session.heartbeat`: `inputAgeMs` — мс с последнего ввода (часы клиента не нужны);
 *   `queueOnly` — обновляет только `client_seen_at` и только в `queued`.
 * - `session.stop` лишь просит, останавливает оркестратор; для завершённой — ничего.
 * - `session.focusWindow` возвращает список уже после переключения; окна больше нет — просто
 *   свежий список.
 * - `session.reportStream` пишет замеры браузера и отдаёт последние кадры игры; `null` — их нет
 *   (старый агент, игра ничего не показывала).
 */
export const SessionRpcs = RpcGroup.make(
  Rpc.make("session.start", {
    payload: Schema.Struct({ appId: Schema.Int }),
    success: SessionView,
    error: Schema.Union([
      GameNotOwned,
      AccessDenied,
      NoServer,
      NoMinutes,
      EpicUnavailable,
    ]),
  }),
  Rpc.make("session.active", { success: Schema.NullOr(SessionView) }),
  Rpc.make("session.watchActive", {
    success: Schema.NullOr(SessionView),
    stream: true,
  }),
  Rpc.make("session.watch", {
    payload: SessionId,
    success: SessionView,
    error: SessionNotFound,
    stream: true,
  }),
  Rpc.make("session.heartbeat", {
    payload: Schema.Struct({
      sessionId: Schema.String,
      inputAgeMs: NonNegativeInt,
      queueOnly: Schema.optional(Schema.Boolean),
    }),
    error: SessionNotFound,
  }),
  Rpc.make("session.reportStream", {
    payload: Schema.Struct({
      sessionId: Schema.String,
      points: Schema.Array(StreamPoint).check(
        Schema.isMaxLength(MAX_STREAM_POINTS),
      ),
    }),
    success: Schema.NullOr(GameFrames),
    error: SessionNotFound,
  }),
  Rpc.make("session.stop", { payload: SessionId, error: SessionNotFound }),
  Rpc.make("session.windows", {
    payload: SessionId,
    success: Schema.Array(SessionWindow),
    error: Schema.Union([SessionNotFound, WindowsUnavailable]),
  }),
  Rpc.make("session.focusWindow", {
    payload: Schema.Struct({
      sessionId: Schema.String,
      windowId: SessionWindowId,
    }),
    success: Schema.Array(SessionWindow),
    error: Schema.Union([SessionNotFound, WindowsUnavailable]),
  }),
).middleware(AuthMiddleware);
