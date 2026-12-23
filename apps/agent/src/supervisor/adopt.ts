import { existsSync, readdirSync } from "node:fs";
import { Deferred, Effect, Option, Scope } from "effect";
import { type ContainerInfo, DockerClient } from "../DockerClient";
import { HELPER_LABEL } from "../Helper";
import { isValidId } from "../ids";
import { LogSink } from "../logs/LogSink";
import { startTails, STEAM_LOG_FILES } from "../logs/tails";
import { sessionLayers } from "../Overlay";
import { OWN_GAME_LABEL } from "../ownGames/scan";
import { SHARED_KEYBOARD_LABEL } from "../StreamAccess";
import type { Checks } from "./checks";
import type { Cleanup } from "./cleanup";
import { isEgs, isOwn } from "./commands";
import {
  BASE_VERSION_LABEL,
  EGS_GAME_LABEL,
  STOP_TIMEOUT_SEC,
  USER_LABEL,
} from "./constants";
import type { SupervisorBase } from "./deps";
import { isHomeGated, isHomeUnfinished, openHomeGate } from "./homeGate";
import { envValue, parseBaseVersion, parseOwnGame } from "./labels";
import type { Launch } from "./launch";
import type { Target } from "./session";
import { containerName, profileSavedMarker } from "./specs";

export const makeAdopt = ({
  config,
  docker,
  scope,
  sessions,
  emit,
  gameAlive,
  countCloudEvents,
  register,
  lifecycle,
  settle,
  keepStopped,
  cleanupLogged,
}: Pick<SupervisorBase, "config" | "docker" | "scope" | "sessions" | "emit"> &
  Pick<Checks, "gameAlive" | "countCloudEvents"> &
  Pick<Launch, "register" | "lifecycle"> &
  Pick<Cleanup, "settle" | "keepStopped" | "cleanupLogged">) => {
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
      // Неизвестная сессия: дом пользователя в слоях её контейнера, поэтому удаляем
      // его только штатной остановкой с сохранением профиля. Остановленный не трогаем,
      // кроме контейнера с меткой `profile-saved`.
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
          // Второй раз профиль не снимается.
          if (existsSync(profileSavedMarker(config, sessionId)))
            return yield* adoptSaved(container, sessionId);
          if (!container.running) {
            yield* Effect.logWarning(
              "Keeping a stopped session container (profile-unsaved)",
              { sessionId, name },
            );
            return yield* stopped;
          }
          if (isHomeUnfinished(config, sessionId, container)) {
            yield* Effect.logWarning(
              "Removing a session container without the player profile",
              { sessionId, name },
            );
            yield* docker.remove(name);
            yield* cleanupLogged(sessionLayers(config, sessionId));
            return yield* stopped;
          }
          const adopted = yield* adoptRunning(container, { stop: true });
          // Stopped отправит finish подхваченной сессии.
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

  /** `undefined` — метки испорчены или сессия уже ведётся. */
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
          ? yield* countCloudEvents(target)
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
      // Новый процесс агента не знает секретов для маскирования в LogSink: достаём
      // их из окружения контейнера отдельным `inspect` (`listByLabel` не отдаёт
      // `Config.Env`). До `startTails`, иначе первые строки хвоста уйдут немаскированными.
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
      // Агент мог упасть между меткой готового дома и открытием ворот.
      if (isHomeGated(container))
        yield* openHomeGate(docker, container.name).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Opening the adopted home gate failed", {
              sessionId,
              error: error.message,
            }),
          ),
        );
      // У контейнера старого агента пароль в `PASSWD`, у нового он пустой.
      const password =
        envValue(inspected?.env, "SELKIES_BASIC_AUTH_PASSWORD") ||
        envValue(inspected?.env, "PASSWD") ||
        undefined;
      const sink = yield* Effect.serviceOption(LogSink);
      if (password !== undefined && Option.isSome(sink))
        sink.value.addSecret(password);
      session.password = password;
      // Таблица токенов потеряна вместе с прошлым процессом: `session.access` остаётся
      // `undefined`, POST владельца не повторяем — Selkies держит таблицу с прошлого
      // запуска, а заново её задаст следующий `SetStreamAccess`.
      const masterToken = envValue(inspected?.env, "SELKIES_MASTER_TOKEN");
      if (masterToken !== undefined && Option.isSome(sink))
        sink.value.addSecret(masterToken);
      session.masterToken = masterToken;
      session.sharedKeyboard = inspected?.labels[SHARED_KEYBOARD_LABEL] === "1";
      // Контейнер шёл до этого запуска агента: хвосты — только с текущего места,
      // без старых строк.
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
   * Профиль уже сохранён — убрать, даже запущенный, без второго снятия профиля.
   * Испорченные метки заменяются нулями: их видит только `snapshot`.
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
   * Живые с испорченными метками (старые, без cg.user) убираются. Остановленные без
   * `profile-saved` не удаляются никогда: в их слоях несохранённый профиль.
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
      if (
        !isHomeUnfinished(config, labelled, container) &&
        (yield* adoptRunning(container, { stop: false })) !== undefined
      )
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

  /** Слои остановленного контейнера не трогаются: в них несохранённый профиль. */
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

  return {
    stop,
    adoptRunning,
    adoptSaved,
    adopt,
    removeHelpers,
    removeOrphanLayers,
  };
};

export type Adopt = ReturnType<typeof makeAdopt>;
