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
import { existsSync, readdirSync } from "node:fs";
import { type AgentReport, type RunningSession } from "@cg/rpc";
import { Context, Deferred, Effect, Layer, Option, Queue, Scope } from "effect";
import { AgentConfig } from "./config";
import {
  type ContainerInfo,
  DockerClient,
  type DockerError,
} from "./DockerClient";
import { HELPER_LABEL } from "./Helper";
import { isValidId } from "./ids";
import { LogSink } from "./logs/LogSink";
import { startTails, STEAM_LOG_FILES } from "./logs/tails";
import { OWN_GAME_LABEL } from "./OwnGames";
import { sessionLayers } from "./Overlay";
import { FreeSpace } from "./DiskSpace";
import { PrefixTemplates } from "./PrefixTemplate";
import type { ProfileCommitter } from "./profile/ProfileCommitter";
import type { ProfileStore } from "./profile/ProfileStore";
import { SHARED_KEYBOARD_LABEL } from "./StreamAccess";
import { TunnelUpstream } from "./TunnelClient";
import { HostProbe } from "./WorkerMonitor";
import { makeCleanup } from "./supervisor/cleanup";
import { makeChecks } from "./supervisor/checks";
import { makeLaunch } from "./supervisor/launch";
import { makeMetrics } from "./supervisor/metrics";
import { makeStreamAccess } from "./supervisor/streamAccess";
import { makeWatchers } from "./supervisor/watchers";
import { isEgs, isOwn } from "./supervisor/commands";
import {
  BASE_VERSION_LABEL,
  EGS_GAME_LABEL,
  HEARTBEAT_INTERVAL,
  STOP_TIMEOUT_SEC,
  USER_LABEL,
} from "./supervisor/constants";
import { envValue, parseBaseVersion, parseOwnGame } from "./supervisor/labels";
import {
  type Session,
  type SessionCommand,
  type Target,
} from "./supervisor/session";
import { containerName, profileSavedMarker } from "./supervisor/specs";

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
  const services = yield* Effect.context<
    AgentConfig | DockerClient | ProfileStore | ProfileCommitter
  >();
  /** Профиль и слои — функции на сервисах агента (их же использует установщик). */
  const withServices = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      AgentConfig | DockerClient | ProfileStore | ProfileCommitter
    >,
  ) => Effect.provideContext(effect, services);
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

  const stop = (sessionId: string) =>
    Effect.gen(function* () {
      if (!isValidId(sessionId)) {
        yield* Effect.logError(
          "Ignored StopSession with an invalid sessionId",
          {
            sessionId,
          },
        );
        return;
      }
      const session = sessions.get(sessionId);
      if (session !== undefined) {
        yield* Deferred.succeed(session.stopRequested, undefined);
        return;
      }
      // Неизвестная сессия: контейнер с её именем удаляется только штатной
      // остановкой — дом пользователя в его слоях. Запущенный наш (например,
      // `docker stop` не удался при прошлой остановке) подхватывается и
      // останавливается как обычно, с сохранением профиля (`Stopped` отправит
      // finish). Без меток профиля — только остановить. Остановленный не трогаем,
      // кроме контейнера с меткой `profile-saved` (его профиль уже сохранён).
      const name = containerName(sessionId);
      const stopped = emit({
        _tag: "Stopped",
        sessionId,
        cloudSynced: false,
        profileSaved: false,
      });
      yield* Effect.forkIn(
        Effect.gen(function* () {
          const container = yield* docker.inspect(name);
          if (container === undefined) return yield* stopped;
          if (container.labels["cg.session"] !== sessionId) {
            yield* Effect.logWarning(
              "Not touching a container without our session label",
              { sessionId, name },
            );
            return yield* stopped;
          }
          // Профиль уже сохранён (прошлый запуск агента не успел убрать): только
          // убрать, второй раз профиль не снимается.
          if (existsSync(profileSavedMarker(config, sessionId)))
            return yield* adoptSaved(container, sessionId);
          if (!container.running) {
            yield* Effect.logWarning(
              "Keeping a stopped session container (profile-unsaved)",
              { sessionId, name },
            );
            return yield* stopped;
          }
          const adopted = yield* adoptRunning(container, { stop: true });
          if (adopted !== undefined) return;
          yield* Effect.logError("profile-unsaved", {
            sessionId,
            container: name,
            reason: "no profile labels",
          });
          yield* docker.stop(name, STOP_TIMEOUT_SEC);
          yield* keepStopped(sessionId, sessionLayers(config, sessionId));
          yield* stopped;
        }).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Stopping unknown session container failed", {
              sessionId,
              error: error.message,
            }).pipe(Effect.andThen(stopped)),
          ),
        ),
        scope,
      );
    });

  /**
   * Запущенный контейнер `cg.session` под надзор: проверка меток (пользователь и
   * база профиля нужны для сохранения; `cg.own-game` — сессия своей игры),
   * состояние игры и облака, жизненный цикл. `stop` — сразу остановить
   * (штатно, с сохранением профиля). `undefined` — метки испорчены (испорченная
   * `cg.own-game` — с предупреждением) или сессия уже ведётся.
   */
  const adoptRunning = (
    container: ContainerInfo,
    options: { readonly stop: boolean },
  ) =>
    Effect.gen(function* () {
      const sessionId = container.labels["cg.session"] ?? "";
      const userId = container.labels[USER_LABEL] ?? "";
      const baseVersion = parseBaseVersion(
        container.labels[BASE_VERSION_LABEL],
      );
      const slot = Number(container.labels["cg.slot"]);
      const appId = Number(container.labels["cg.app"]);
      const ownGame = parseOwnGame(container.labels[OWN_GAME_LABEL]);
      const egsAppName = container.labels[EGS_GAME_LABEL];
      if (!ownGame.ok) {
        yield* Effect.logWarning(
          "Session container has a broken own-game label",
          {
            sessionId,
            name: container.name,
            label: container.labels[OWN_GAME_LABEL],
          },
        );
        return undefined;
      }
      if (
        !isValidId(sessionId) ||
        !isValidId(userId) ||
        baseVersion === undefined ||
        !Number.isInteger(slot) ||
        !Number.isInteger(appId) ||
        sessions.has(sessionId)
      )
        return undefined;
      const target: Target = {
        name: container.name,
        appId,
        ownGame: ownGame.pkg,
        egs: egsAppName !== undefined ? { appName: egsAppName } : undefined,
      };
      const gameRunning = yield* gameAlive(target).pipe(
        Effect.orElseSucceed(() => false),
      );
      const cloudBaseline =
        gameRunning && !isOwn(target) && !isEgs(target)
          ? yield* cloudCount(target)
          : undefined;
      // Пока шли проверки, сессию мог подхватить параллельный StopSession.
      if (sessions.has(sessionId)) return undefined;
      const session = yield* register({
        sessionId,
        userId,
        baseVersion,
        appId,
        ownGame: ownGame.pkg,
        egs: target.egs,
        slot,
        name: container.name,
        created: true,
        gameRunning,
        cloudBaseline,
      });
      if (options.stop)
        yield* Deferred.succeed(session.stopRequested, undefined);
      yield* Effect.logInfo("Adopted running session container", {
        sessionId,
        slot,
        gameRunning,
        stopping: options.stop,
      });
      // Пароль контейнера (`PASSWD`) — секрет для маскирования, зарегистрированный
      // в LogSink в этом же процессе агента на прошлом `launch` уже потерян
      // (новый процесс после перезапуска): достаём его снова из окружения
      // контейнера. `listByLabel` (вызывающий здесь — `adopt`) не отдаёт
      // `Config.Env`, поэтому читаем его через отдельный `inspect`, не полагаясь
      // на то, чем был вызван `adoptRunning`. До `startTails` (итоговое ревью,
      // Important I3) — по той же причине, что и в `launch`: иначе первые
      // строки хвоста могут уйти немаскированными.
      const inspected = yield* docker
        .inspect(container.name)
        .pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning(
              "Reading adopted container env for secret masking failed",
              { sessionId, error: error.message },
            ).pipe(Effect.as(undefined)),
          ),
        );
      const password = envValue(inspected?.env, "PASSWD");
      const sink = yield* Effect.serviceOption(LogSink);
      if (password !== undefined && Option.isSome(sink))
        sink.value.addSecret(password);
      session.password = password;
      // Главный ключ Selkies (задача 4): тем же путём, что и пароль выше —
      // контейнер уже нёс его в окружении, если прошлый агент включил
      // защищённый режим. Таблицу токенов (`session.access`) агент не знает
      // (новый процесс потерял её, как и всё остальное состояние в памяти) —
      // оставляем `undefined`: POST владельца не шлём повторно, Selkies уже
      // держит свою таблицу с прошлого запуска (задача 5 обновит явно).
      const masterToken = envValue(inspected?.env, "SELKIES_MASTER_TOKEN");
      if (masterToken !== undefined && Option.isSome(sink))
        sink.value.addSecret(masterToken);
      session.masterToken = masterToken;
      // Та же `inspect` — новый запрос к Docker не нужен: метка общей
      // клавиатуры лежит в тех же `Config.Labels`, что и метки `cg.*`.
      session.sharedKeyboard = inspected?.labels[SHARED_KEYBOARD_LABEL] === "1";
      // Контейнер уже шёл до этого запуска агента: хвосты — только с текущего
      // места в файлах/выводе, без старых строк.
      session.tails = yield* startTails({
        container: session.name,
        overlays: session.overlays,
        files: STEAM_LOG_FILES.session,
        meta: { sessionId: session.sessionId },
        fromNow: true,
      }).pipe(
        Effect.provideService(DockerClient, docker),
        Effect.provideService(Scope.Scope, session.scope),
      );
      yield* Effect.forkIn(lifecycle(session, undefined), scope);
      return session;
    });

  /**
   * Контейнер с меткой `profile-saved` (профиль уже сохранён, а убрать его
   * прошлый запуск агента не успел): под надзор в фазе `stopping` и сразу
   * `settle` в режиме `remove` (запущенный — тоже, профиль второй раз не
   * снимается), затем `Stopped`. Метки, кроме `cg.session`, здесь не нужны —
   * испорченные заменяются нулями (их видит только `snapshot`).
   */
  const adoptSaved = (container: ContainerInfo, sessionId: string) =>
    Effect.gen(function* () {
      // Сессию мог уже подхватить параллельный StopSession (после своего inspect).
      if (sessions.has(sessionId)) return;
      const label = (name: string) => {
        const value = Number(container.labels[name]);
        return Number.isInteger(value) ? value : 0;
      };
      const session = yield* register({
        sessionId,
        userId: container.labels[USER_LABEL] ?? "",
        baseVersion:
          parseBaseVersion(container.labels[BASE_VERSION_LABEL]) ?? null,
        appId: label("cg.app"),
        slot: label("cg.slot"),
        name: container.name,
        created: true,
        phase: "stopping",
      });
      yield* Effect.logInfo(
        "Removing a session container with a saved profile",
        {
          sessionId,
          name: container.name,
          running: container.running,
        },
      );
      yield* Effect.forkIn(
        settle(session, "remove", {
          _tag: "Stopped",
          sessionId,
          cloudSynced: false,
          profileSaved: true,
        }),
        scope,
      );
    });

  /**
   * Контейнеры, пережившие перезапуск агента: с меткой `profile-saved` — удалить
   * со слоями (`adoptSaved`), живые подхватить, живые с испорченными метками
   * (MVP-2, без cg.user) убрать. Остановленные без метки не удаляются никогда: в
   * их слоях — несохранённый профиль (`profile-unsaved`).
   */
  const adopt = Effect.gen(function* () {
    const containers = yield* docker.listByLabel("cg.session");
    for (const container of containers) {
      const labelled = container.labels["cg.session"] ?? "";
      if (
        isValidId(labelled) &&
        !sessions.has(labelled) &&
        existsSync(profileSavedMarker(config, labelled))
      ) {
        yield* adoptSaved(container, labelled);
        continue;
      }
      if (!container.running) {
        const sessionId = container.labels["cg.session"] ?? "";
        yield* Effect.logWarning(
          "Keeping stopped session container (profile-unsaved)",
          { name: container.name, sessionId },
        );
        // Агент мог упасть между остановкой и снятием метки volatile.
        if (isValidId(sessionId))
          yield* keepStopped(sessionId, sessionLayers(config, sessionId));
        continue;
      }
      if ((yield* adoptRunning(container, { stop: false })) !== undefined)
        continue;
      yield* Effect.logInfo("Removing leftover session container", {
        name: container.name,
      });
      yield* docker.remove(container.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing leftover container failed", {
            name: container.name,
            error: error.message,
          }),
        ),
      );
    }
  });

  /** Помощники (`cg.helper`) прошлого запуска агента: одноразовые, убрать. */
  const removeHelpers = Effect.gen(function* () {
    for (const helper of yield* docker.listByLabel(HELPER_LABEL))
      yield* docker.remove(helper.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing leftover helper failed", {
            name: helper.name,
            error: error.message,
          }),
        ),
      );
  });

  /**
   * Слои сессий (тома `cg-s-<id>-*` и `<SCRATCH_DIR>/<id>`), у которых контейнера
   * `cg-session-<id>` нет вовсе и которые не под надзором. Слои остановленного
   * контейнера — его, не трогаются.
   */
  const removeOrphanLayers = Effect.gen(function* () {
    const ids = new Set<string>();
    for (const volume of yield* docker.listVolumes("cg.session")) {
      const id = volume.labels["cg.session"] ?? "";
      if (isValidId(id)) ids.add(id);
    }
    const dirs = yield* Effect.try(() =>
      readdirSync(config.scratchDir, { withFileTypes: true }),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Reading the scratch dir failed", {
          scratchDir: config.scratchDir,
          error: String(error),
        }).pipe(Effect.as([])),
      ),
    );
    for (const dir of dirs)
      if (dir.isDirectory() && isValidId(dir.name)) ids.add(dir.name);
    for (const id of ids) {
      // Слои сессии под надзором (например, `adoptSaved`) убирает сама сессия.
      if (sessions.has(id)) continue;
      if ((yield* docker.inspect(containerName(id))) !== undefined) continue;
      yield* Effect.logInfo("Removing orphan session layers", {
        sessionId: id,
      });
      yield* cleanupLogged(sessionLayers(config, id));
    }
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
    AgentConfig | DockerClient | ProfileStore | ProfileCommitter
  > = Layer.effect(SessionSupervisor, make);
}
