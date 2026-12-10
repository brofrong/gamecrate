// Представление сессии `SessionView` из строки БД: этап экрана загрузки и
// его время, очередь, лимит тарифа, игровое время.
import {
  cloudServers,
  Db,
  games,
  type InstallStage as DbInstallStage,
  installJobs,
  installStageMarks,
  isActive,
  playSegments,
  sessionLimit,
  type SessionStage as DbSessionStage,
  type SessionState as DbSessionState,
  sessionStageMarks,
  sessions,
  terminalStates,
} from "@cg/db";
import {
  type CloudStage,
  isSessionId,
  type SessionLimitView,
  type SessionQueue,
  type SessionTiming,
  type SessionView,
  type StageTiming,
} from "@cg/rpc";
import { and, asc, eq, inArray, max, ne, type SQL } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { loadSessionSettings } from "../admin/settings";
import * as CloudRepo from "../library/CloudRepo";
import * as StageNorms from "./StageNorms";

/** Строка сессии вместе с названием игры и байтами её задачи установки (если есть). */
const sessionWithGame = {
  id: sessions.id,
  userId: sessions.userId,
  appId: sessions.appId,
  gameName: games.name,
  state: sessions.state,
  streamUrl: sessions.streamUrl,
  failReason: sessions.failReason,
  stateSince: sessions.stateSince,
  createdAt: sessions.createdAt,
  installJobId: sessions.installJobId,
  stage: sessions.stage,
  installStage: installJobs.stage,
  installBytesDownloaded: installJobs.bytesDownloaded,
  installBytesTotal: installJobs.bytesTotal,
  queuePosition: sessions.queuePosition,
  queueTotal: sessions.queueTotal,
  queueEtaMinutes: sessions.queueEtaMinutes,
  queueCloudSince: sessions.queueCloudSince,
  limitGraceUntil: sessions.limitGraceUntil,
  stopRequestedAt: sessions.stopRequestedAt,
  streamToken: sessions.streamToken,
  streamProtected: sessions.streamProtected,
  steamDialogTitle: sessions.steamDialogTitle,
  steamDialogSince: sessions.steamDialogSince,
};

type SessionWithGame = {
  readonly id: string;
  readonly userId: string;
  readonly appId: number;
  readonly gameName: string;
  readonly state: DbSessionState;
  readonly streamUrl: string | null;
  readonly failReason: string | null;
  readonly stateSince: Date;
  readonly createdAt: Date;
  readonly installJobId: string | null;
  readonly stage: DbSessionStage | null;
  readonly installStage: DbInstallStage | null;
  readonly installBytesDownloaded: number | null;
  readonly installBytesTotal: number | null;
  readonly queuePosition: number | null;
  readonly queueTotal: number | null;
  readonly queueEtaMinutes: number | null;
  readonly queueCloudSince: Date | null;
  readonly limitGraceUntil: Date | null;
  readonly stopRequestedAt: Date | null;
  readonly streamToken: string | null;
  readonly streamProtected: boolean;
  readonly steamDialogTitle: string | null;
  readonly steamDialogSince: Date | null;
};

/**
 * Сессии с названием игры, отобранные по `where`. Экспортирована только ради
 * `test/session/rpc.test.ts` (`watchActive ignores another user's sessions`): тест
 * подсчитывает по аргументу `where`, сколько раз на самом деле читалось
 * активное представление конкретного пользователя — иначе отличить "фильтр
 * `isOwnSession` отбросил чужое уведомление" от "отбросил `changesWith`,
 * потому что значение не изменилось" нельзя: `activeView`/`activeRow` как
 * JS-функции вызываются один раз при подписке (строят Effect), а повторные
 * чтения по уведомлениям — это повторный запуск того же Effect, и видно их
 * только на этом уровне. Поведение не меняется, только видимость.
 */
export const selectSessions = (where: SQL | undefined) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select(sessionWithGame)
      .from(sessions)
      .innerJoin(games, eq(sessions.appId, games.appId))
      .leftJoin(installJobs, eq(sessions.installJobId, installJobs.id))
      .where(where);
  });

/**
 * Процент установки: `bytesDownloaded`/`bytesTotal` задачи установки, `0` пока
 * `bytesTotal` не пришёл (ещё 0 или неизвестен) — не деление на 0; всегда в
 * 0..100 (скачано бывает больше заявленного). Только в
 * `installing`: `installJobId` не очищается после установки (история), поэтому
 * в других состояниях процент не считаем.
 */
const installPercentOf = (
  state: DbSessionState,
  bytesDownloaded: number | null,
  bytesTotal: number | null,
): number | null => {
  if (state !== "installing") return null;
  if (bytesTotal === null || bytesTotal === 0) return 0;
  const percent = Math.floor((100 * (bytesDownloaded ?? 0)) / bytesTotal);
  return Math.min(100, Math.max(0, percent));
};

/**
 * Этап задачи установки, которую сессия ждёт (экран загрузки) — как
 * `installPercentOf`, только в `installing`: `installJobId` не очищается
 * после установки (история), поэтому в других состояниях этап не её.
 */
const installStageOf = (
  state: DbSessionState,
  installStage: DbInstallStage | null,
): DbInstallStage | null => (state === "installing" ? installStage : null);

/**
 * Окно Steam внутри сессии ждёт ответа игрока (`SessionView.steamDialog`,
 * спека 2026-12-09-steam-dialogs): только пока `starting` и заголовок есть
 * (`steamDialogTitle`) — иначе null, даже если колонка почему-то не очищена.
 * `since` — `steamDialogSince`, а если его нет (старая строка) — `stateSince`.
 */
const steamDialogOf = (
  row: SessionWithGame,
): { readonly title: string; readonly since: string } | null => {
  if (row.state !== "starting" || row.steamDialogTitle === null) return null;
  return {
    title: row.steamDialogTitle,
    since: (row.steamDialogSince ?? row.stateSince).toISOString(),
  };
};

/**
 * Игровое время сессии в секундах: сумма billable-отрезков, открытый — до `now`
 * (а не до сохранённого `endedAt`, который продлевается только heartbeat'ом агента).
 */
const playedSeconds = (sessionId: string, now: Date) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const segments = yield* db
      .select({
        startedAt: playSegments.startedAt,
        endedAt: playSegments.endedAt,
        open: playSegments.open,
      })
      .from(playSegments)
      .where(
        and(
          eq(playSegments.sessionId, sessionId),
          eq(playSegments.billable, true),
        ),
      );
    const totalMs = segments.reduce((sum, segment) => {
      const end = segment.open ? now : segment.endedAt;
      return sum + Math.max(0, end.getTime() - segment.startedAt.getTime());
    }, 0);
    return Math.floor(totalMs / 1000);
  });

/**
 * Когда пользователь играл до этой сессии: конец последнего его отрезка в других сессиях
 * (индекс `play_segments_user_ended_idx`), null — не играл.
 */
const previousPlayedAt = (userId: string, sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ endedAt: max(playSegments.endedAt) })
      .from(playSegments)
      .where(
        and(
          eq(playSegments.userId, userId),
          ne(playSegments.sessionId, sessionId),
        ),
      );
    return row?.endedAt ?? null;
  });

/**
 * Отметки этапов по времени → `StageTiming`: этап кончается со следующей
 * отметкой (последний — ещё идёт, `endedAt` null), норма — `normOf(stage)`.
 */
const stageTimings = <S extends string>(
  marks: ReadonlyArray<{ readonly stage: S; readonly at: Date }>,
  normOf: (stage: S) => number | undefined,
): Array<StageTiming> =>
  marks.map((mark, i) => ({
    stage: mark.stage,
    startedAt: mark.at.toISOString(),
    endedAt: marks[i + 1]?.at.toISOString() ?? null,
    normMs: normOf(mark.stage) ?? null,
  }));

/**
 * Время экрана загрузки (`SessionView.timing`): null, когда сессия уже не на
 * нём (`stage = visible` или терминальное состояние) — тогда ни отметки, ни
 * нормы не читаются. Отметки установки — только в `installing` (как
 * `installStageOf`: `installJobId` после установки остаётся для истории).
 * Нормы — `StageNorms.normsFor` (кэш по `appId`), у `downloading` нормы нет.
 *
 * `serverNow` ниже — часы процесса api, а отметки этапов (`session_stage_marks`/
 * `install_stage_marks`) пишет оркестратор своими часами (`SessionRunner`):
 * корректно, пока api и оркестратор — один хост с одним системным клоком. При
 * переходе на несколько хостов `serverNow` надо брать из БД (`now()`), а не из
 * часов процесса api.
 */
const timingOf = (row: SessionWithGame, now: Date) =>
  Effect.gen(function* () {
    if (terminalStates.includes(row.state) || row.stage === "visible") {
      return null;
    }
    const db = yield* Db;
    const launchMarks = yield* db
      .select({ stage: sessionStageMarks.stage, at: sessionStageMarks.at })
      .from(sessionStageMarks)
      .where(eq(sessionStageMarks.sessionId, row.id))
      .orderBy(asc(sessionStageMarks.at));
    const installJobId = row.state === "installing" ? row.installJobId : null;
    const installMarks =
      installJobId === null
        ? []
        : yield* db
            .select({
              stage: installStageMarks.stage,
              at: installStageMarks.at,
            })
            .from(installStageMarks)
            .where(eq(installStageMarks.jobId, installJobId))
            .orderBy(asc(installStageMarks.at));
    const norms = yield* StageNorms.normsFor(row.appId);
    return {
      serverNow: now.toISOString(),
      launch: stageTimings(launchMarks, (stage) => norms.launch[stage]).filter(
        (timing) => timing.stage !== "visible",
      ),
      install: stageTimings(installMarks, (stage) =>
        stage === "downloading" ? undefined : norms.install[stage],
      ),
      launchNormMs: norms.launchTotal,
    } satisfies SessionTiming;
  });

/**
 * `SessionView.queue`: только в `queued` с посчитанной позицией
 * (`queuePosition` не null — планировщик очереди пишет все три поля одним
 * отчётом, `queueTotal`/`queueEtaMinutes` защищаемся запасным значением
 * просто на случай рассинхрона, а не ломаем вид отсутствующим числом).
 * `cloudStartingSince` — тем же отчётом (`queue_cloud_since`), в ISO 8601.
 * `cloudStage` — этап самого раннего поднимающегося облачного сервера (тот же,
 * от которого оркестратор считает `queue_cloud_since`), только когда
 * `cloudStartingSince` задан.
 */
const queueOf = (row: SessionWithGame) =>
  Effect.gen(function* () {
    if (row.state !== "queued" || row.queuePosition === null) return null;
    const cloudStage =
      row.queueCloudSince === null ? null : yield* startingCloudStage;
    return {
      position: row.queuePosition,
      total: row.queueTotal ?? row.queuePosition,
      etaMinutes: row.queueEtaMinutes,
      cloudStartingSince: row.queueCloudSince?.toISOString() ?? null,
      cloudStage,
    } satisfies SessionQueue;
  });

/**
 * Этап самого раннего ещё не готового облачного сервера: `requested`/`creating`
 * — `ordering`, `booting` — `booting`; такого сервера нет — `null`.
 */
const startingCloudStage: Effect.Effect<CloudStage | null, never, Db> =
  Effect.gen(function* () {
    const db = yield* Db;
    const [server] = yield* db
      .select({ state: cloudServers.state })
      .from(cloudServers)
      .where(inArray(cloudServers.state, ["requested", "creating", "booting"]))
      .orderBy(asc(cloudServers.createdAt))
      .limit(1)
      .pipe(Effect.orDie);
    if (server === undefined) return null;
    return server.state === "booting" ? "booting" : "ordering";
  });

/**
 * `SessionView.limit`: только в `playing`/`idle_warning`, когда у тарифа
 * действует лимит минут или длины сессии (`sessionLimit`, `@cg/db`);
 * `deadline` — `now + max(0, remainingMs)` (остаток не бывает отрицательным
 * на экране, даже если расчёт между тиками на миг ушёл в долг), но не раньше
 * `limit_grace_until` — окна предупреждения, раньше которого оркестратор сессию
 * по лимиту не останавливает.
 */
const limitOf = (row: SessionWithGame, now: Date) =>
  Effect.gen(function* () {
    if (row.state !== "playing" && row.state !== "idle_warning") return null;
    const limit = yield* sessionLimit(row.userId, row.id, now);
    if (limit === null) return null;
    const byRemainder = now.getTime() + Math.max(0, limit.remainingMs);
    const deadline =
      row.limitGraceUntil === null
        ? byRemainder
        : Math.max(byRemainder, row.limitGraceUntil.getTime());
    return {
      deadline: new Date(deadline).toISOString(),
      reason: limit.reason,
    } satisfies SessionLimitView;
  });

/**
 * `SessionView.installExpected`: только в `queued` без своей задачи установки
 * (`installJobId === null` — пока задачи нет, оркестратор решит на своём
 * тике), когда облачный статус игры (`CloudRepo.cloudStatuses`) не `Ready` —
 * почти наверняка перед запуском придётся ставить игру. Своя игра всегда
 * `Ready` → `false`. Запрос к `cloudStatuses` делается только для `queued` —
 * в остальных состояниях он не нужен (`toView` синхронно читает строку в
 * других случаях).
 */
const installExpectedOf = (row: SessionWithGame) =>
  Effect.gen(function* () {
    if (row.state !== "queued" || row.installJobId !== null) return false;
    const statuses = yield* CloudRepo.cloudStatuses([row.appId]);
    return CloudRepo.cloudStatusOf(statuses, row.appId)._tag !== "Ready";
  });

/** `SessionView` из строки: игровое время и (в `idle_warning`) срок автозакрытия. */
export const toView = (row: SessionWithGame) =>
  Effect.gen(function* () {
    const now = yield* DateTime.nowAsDate;
    const idleDeadline =
      row.state === "idle_warning"
        ? new Date(
            row.stateSince.getTime() +
              (yield* loadSessionSettings).idleGraceMinutes * 60_000,
          ).toISOString()
        : null;
    return {
      id: row.id,
      appId: row.appId,
      gameName: row.gameName,
      state: row.state,
      streamReady: row.streamUrl !== null,
      failReason: row.failReason,
      idleDeadline,
      installPercent: installPercentOf(
        row.state,
        row.installBytesDownloaded,
        row.installBytesTotal,
      ),
      stage: row.stage,
      installStage: installStageOf(row.state, row.installStage),
      hadInstall: row.installJobId !== null,
      timing: yield* timingOf(row, now),
      playedSeconds: yield* playedSeconds(row.id, now),
      previousPlayedAt:
        (yield* previousPlayedAt(row.userId, row.id))?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      queue: yield* queueOf(row),
      limit: yield* limitOf(row, now),
      stopRequested: row.stopRequestedAt !== null,
      installExpected: yield* installExpectedOf(row),
      streamToken: row.streamProtected ? row.streamToken : null,
      steamDialog: steamDialogOf(row),
    } satisfies SessionView;
  });

/** Активная сессия пользователя (не более одной — частичный уникальный индекс). */
export const activeRow = (userId: string) =>
  Effect.gen(function* () {
    const [row] = yield* selectSessions(
      and(eq(sessions.userId, userId), isActive),
    );
    return row;
  });

/** Представление активной сессии пользователя или null. */
export const activeView = (
  userId: string,
): Effect.Effect<SessionView | null, never, Db> =>
  activeRow(userId).pipe(
    Effect.flatMap((row) =>
      row === undefined ? Effect.succeed(null) : toView(row),
    ),
    Effect.orDie,
  );

// Функции по `sessionId` из запроса сначала проверяют формат (`isSessionId`):
// не uuid — сессии заведомо нет, БД не спрашиваем.

/** Представление сессии пользователя; чужая или нет — undefined. */
export const ownView = (
  userId: string,
  sessionId: string,
): Effect.Effect<SessionView | undefined, never, Db> =>
  Effect.gen(function* () {
    if (!isSessionId(sessionId)) return undefined;
    const [row] = yield* selectSessions(
      and(eq(sessions.id, sessionId), eq(sessions.userId, userId)),
    );
    return row === undefined ? undefined : yield* toView(row);
  }).pipe(Effect.orDie);

/**
 * Принадлежит ли сессия пользователю (в любом состоянии, в т. ч. уже
 * терминальном) — чтобы `session.watchActive` отличал свои уведомления
 * `SessionEvents` от чужих. Формат id неверный — заведомо `false`, БД не
 * спрашиваем.
 */
export const isOwnSession = (
  userId: string,
  sessionId: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    if (!isSessionId(sessionId)) return false;
    const db = yield* Db;
    const [row] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
    return row !== undefined;
  }).pipe(Effect.orDie);
