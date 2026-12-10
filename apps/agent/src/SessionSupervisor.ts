// SessionSupervisor: контейнеры сессий на воркере. По команде оркестратора
// готовит overlay-слои, создаёт контейнер, кладёт в него профиль пользователя и
// запускает, ждёт Selkies, следит за процессом игры; при остановке ждёт выгрузку
// облака Steam, сохраняет профиль и убирает контейнер со слоями (профиль не
// сохранён — контейнер со слоями остаётся). Зависшую остановку (процесс в
// D-состоянии) повторяет в фоне, пока контейнер не уберётся (после
// `CLEANUP_GIVE_UP` — реже и с `session-container-stuck`), итог сессии сообщает
// сразу (`cleanupPending`). Отчёты складывает в очередь `reports` (их по порядку
// отправляет OrchestratorLink). Пока игра идёт, снимает замеры её ресурсов
// (`SessionMetrics`, спека 2026-10-29 §4.1).
import { type AgentReport, type RunningSession } from "@cg/rpc";
import { Context, Effect, Layer, Queue } from "effect";
import { AgentConfig } from "./config";
import { DockerClient, type DockerError } from "./DockerClient";
import { isValidId } from "./ids";
import { FreeSpace } from "./DiskSpace";
import { PrefixTemplates } from "./PrefixTemplate";
import { TunnelUpstream } from "./TunnelClient";
import { HostProbe } from "./WorkerMonitor";
import { makeAdopt } from "./supervisor/adopt";
import type { AgentServices } from "./supervisor/deps";
import { makeCleanup } from "./supervisor/cleanup";
import { makeChecks } from "./supervisor/checks";
import { makeLaunch } from "./supervisor/launch";
import { makeMetrics } from "./supervisor/metrics";
import { makeStreamAccess } from "./supervisor/streamAccess";
import { makeWatchers } from "./supervisor/watchers";
import { HEARTBEAT_INTERVAL } from "./supervisor/constants";
import { type Session, type SessionCommand } from "./supervisor/session";

export { commands, gameCommands } from "./supervisor/commands";
export {
  ACCESS_REPOST_INTERVAL,
  BASE_VERSION_LABEL,
  CLEANUP_GIVE_UP,
  CLEANUP_RETRY,
  CLEANUP_STUCK_RETRY,
  CLOUD_LOG,
  CLOUD_MARKER,
  CLOUD_POLL,
  CLOUD_TIMEOUT,
  EGS_GAME_LABEL,
  failReasons,
  GAME_EXIT_FILE,
  GAME_EXIT_POLL,
  GAME_EXIT_TIMEOUT,
  GAME_POLL,
  GPU_FAILURE_LINE,
  HEARTBEAT_INTERVAL,
  LOGIN_LOG_POLL,
  LOGIN_LOG_TIMEOUT,
  PROFILE_SAVED_MARKER,
  READY_POLL,
  READY_TIMEOUT,
  SEEDED_LOGIN_TIMEOUT,
  SELKIES_PORT,
  SHM_SIZE_BYTES,
  STAGE_CHECK_TIMEOUT,
  STAGE_POLL,
  STAGE_SLOW_AFTER,
  STAGE_SLOW_POLL,
  STOP_TIMEOUT_SEC,
  USER_LABEL,
} from "./supervisor/constants";
export { parseEgsExitReason, parseGameExit } from "./supervisor/parsers";
export type { SessionCommand } from "./supervisor/session";
export {
  containerName,
  desktopSpec,
  profileSavedMarker,
  sessionPassword,
  sessionSpec,
  streamUrlFor,
} from "./supervisor/specs";

/** Допустимый `sessionId`/`userId` (см. `ids.ts`). */
export { isValidId };

export interface SessionSupervisorShape {
  /** Команда оркестратора; возвращается сразу, работа идёт в фоне. */
  readonly handle: (command: SessionCommand) => Effect.Effect<void>;
  /** Живые сессии для `agent.connect.running` (с момента приёма StartSession). */
  readonly snapshot: Effect.Effect<ReadonlyArray<RunningSession>>;
  /** Отчёты оркестратору в порядке возникновения. */
  readonly reports: Queue.Queue<AgentReport>;
  /**
   * Сессия идёт на этом агенте и её стрим готов (после `StreamReady`, до
   * начала остановки): только к такой открывается тоннель стрима
   * (`TunnelClient`, спека 2026-11-09 §4).
   */
  readonly hasStream: (sessionId: string) => boolean;
}

const make = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const docker = yield* DockerClient;
  const probe = yield* HostProbe;
  const freeSpace = yield* FreeSpace;
  const templates = yield* PrefixTemplates;
  const scope = yield* Effect.scope;
  /** Адрес Selkies сессии для `postTokens` (задача 4); тесты подставляют фейк. */
  const upstreamFor = yield* TunnelUpstream;
  const services = yield* Effect.context<AgentServices>();
  /** Профиль и слои — функции на сервисах агента (их же использует установщик). */
  const withServices = <A, E>(effect: Effect.Effect<A, E, AgentServices>) =>
    Effect.provideContext(effect, services);
  const sessions = new Map<string, Session>();
  const reports = yield* Queue.unbounded<AgentReport>();
  const emit = (report: AgentReport) =>
    Queue.offer(reports, report).pipe(Effect.asVoid);

  const { exec, cloudCount, gameAlive, awaitGameExit, waitReady } = makeChecks({
    docker,
  });

  const { postOwnerTable, setStreamAccess, repostAccess } = makeStreamAccess({
    sessions,
    emit,
    upstreamFor,
  });

  const { finalMetrics, sampleGame } = makeMetrics({ docker, probe, emit });

  const { watchGame, reportStage, watchStage, watchSeededLogin, waitCloud } =
    makeWatchers({
      docker,
      emit,
      exec,
      gameAlive,
      cloudCount,
      finalMetrics,
      sampleGame,
    });

  const { cleanupLogged, keepStopped, settle, finish, fail } = makeCleanup({
    config,
    docker,
    templates,
    scope,
    withServices,
    sessions,
    emit,
    exec,
    cloudCount,
    awaitGameExit,
    finalMetrics,
    waitCloud,
  });

  const { lifecycle, register, start } = makeLaunch({
    config,
    docker,
    freeSpace,
    scope,
    withServices,
    sessions,
    emit,
    waitReady,
    postOwnerTable,
    repostAccess,
    watchGame,
    watchStage,
    watchSeededLogin,
    reportStage,
    finish,
    fail,
  });

  const { stop, adopt, removeHelpers, removeOrphanLayers } = makeAdopt({
    config,
    docker,
    scope,
    sessions,
    emit,
    gameAlive,
    cloudCount,
    register,
    lifecycle,
    settle,
    keepStopped,
    cleanupLogged,
  });

  // Помощники — до подхвата: оставшийся hold держит тома смонтированными, а
  // метку volatile снимают только с размонтированных.
  yield* removeHelpers;
  yield* adopt;
  yield* removeOrphanLayers;

  // Heartbeat: все живые сессии, включая создаваемые и останавливаемые.
  yield* Effect.sleep(HEARTBEAT_INTERVAL).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        emit({ _tag: "Heartbeat", sessionIds: [...sessions.keys()] }),
      ),
    ),
    Effect.forever,
    Effect.forkIn(scope),
  );

  return {
    handle: (command) => {
      switch (command._tag) {
        case "StartSession":
          return start(command);
        case "StopSession":
          return stop(command.sessionId);
        case "SetStreamAccess":
          return setStreamAccess(command);
      }
    },
    snapshot: Effect.sync(() =>
      [...sessions.values()].map((session) => ({
        sessionId: session.sessionId,
        slot: session.slot,
        streamUrl: session.streamUrl,
        gameRunning: session.gameRunning,
      })),
    ),
    reports,
    hasStream: (sessionId) => sessions.get(sessionId)?.phase === "ready",
  } satisfies SessionSupervisorShape;
});

export class SessionSupervisor extends Context.Service<
  SessionSupervisor,
  SessionSupervisorShape
>()("@cg/agent/SessionSupervisor") {
  /**
   * Подхватывает контейнеры с меткой `cg.session` при старте, убирает забытых
   * помощников и осиротевшие слои (Docker недоступен — ошибка слоя), запускает
   * heartbeat.
   */
  static readonly layer: Layer.Layer<
    SessionSupervisor,
    DockerError,
    AgentServices
  > = Layer.effect(SessionSupervisor, make);
}
