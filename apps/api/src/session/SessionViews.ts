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
 * Экспорт только для теста `watchActive ignores another user's sessions`
 * (`test/session/rpc.test.ts`): повторные
 * чтения — перезапуск одного Effect, и сосчитать их можно лишь здесь, по `where`.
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
 * Только в `installing`: `installJobId` после установки остаётся для истории.
 * Ограничение 0..100 — скачано бывает больше заявленного.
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

/** Только в `installing`, как `installPercentOf`. */
const installStageOf = (
  state: DbSessionState,
  installStage: DbInstallStage | null,
): DbInstallStage | null => (state === "installing" ? installStage : null);

/**
 * Окно Steam ждёт ответа игрока: только в `starting`, даже если колонку не очистили.
 * Без `steamDialogSince` (старая строка) `since` берётся из `stateSince`.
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
 * Секунды billable-отрезков; открытый считается до `now`, а не до `endedAt`,
 * который продлевается только heartbeat'ом агента.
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
 * Конец последнего отрезка в других сессиях (индекс `play_segments_user_ended_idx`); null — не
 * играл.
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

/** Этап кончается со следующей отметкой; у последнего `endedAt` null — ещё идёт. */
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
 * `serverNow` — часы процесса api, а отметки этапов пишет оркестратор своими часами:
 * верно, пока они на одном хосте. На нескольких хостах брать `now()` из БД.
 * У `downloading` нормы нет.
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
 * Планировщик очереди (оркестратор) пишет `queue_*` одним отчётом; запасное значение
 * `total` — только на случай рассинхрона. `queue_cloud_since` он считает от того же
 * самого раннего поднимающегося сервера, что и `startingCloudStage`.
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
 * Остаток между тиками может на миг уйти в долг — на экране он не отрицательный.
 * `deadline` не раньше `limit_grace_until`: до него оркестратор по лимиту не останавливает.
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
 * Пока задачи установки нет (оркестратор решит на своём тике), а игра не `Ready`
 * в облаке — почти наверняка придётся ставить. Своя игра всегда `Ready`.
 */
const installExpectedOf = (row: SessionWithGame) =>
  Effect.gen(function* () {
    if (row.state !== "queued" || row.installJobId !== null) return false;
    const statuses = yield* CloudRepo.cloudStatuses([row.appId]);
    return CloudRepo.cloudStatusOf(statuses, row.appId)._tag !== "Ready";
  });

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

/** Чужая или нет — undefined. */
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

/** В любом состоянии, включая терминальное: `session.watchActive` отсеивает чужие уведомления. */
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
