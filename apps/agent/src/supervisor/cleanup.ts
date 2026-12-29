import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
  Redacted,
  Result,
  Scope,
} from "effect";
import { LogSink } from "../logs/LogSink";
import { cleanup, type Overlays, unmarkVolatile } from "../Overlay";
import { saveProfile } from "../profile/HomeProfile";
import { readSteamLibraries } from "../steam/library";
import { clearLaunchOptions } from "../steam/seedContainer";
import type { Checks } from "./checks";
import { gameCommands, isEgs, isOwn } from "./commands";
import {
  CLEANUP_GIVE_UP,
  CLEANUP_RETRY,
  CLEANUP_STUCK_RETRY,
  STOP_TIMEOUT_SEC,
} from "./constants";
import type { SupervisorBase } from "./deps";
import { markKept } from "./keptSessions";
import type { Metrics } from "./metrics";
import type { Abort, CleanupMode, Outcome, Session } from "./session";
import { profileSavedMarker } from "./specs";
import type { Watchers } from "./watchers";

export const makeCleanup = ({
  config,
  docker,
  templates,
  scope,
  withServices,
  sessions,
  emit,
  exec,
  countCloudEvents,
  awaitGameExit,
  finalMetrics,
  waitCloud,
}: Pick<
  SupervisorBase,
  | "config"
  | "docker"
  | "templates"
  | "scope"
  | "withServices"
  | "sessions"
  | "emit"
> &
  Pick<Checks, "exec" | "countCloudEvents" | "awaitGameExit"> &
  Pick<Metrics, "finalMetrics"> &
  Pick<Watchers, "waitCloud">) => {
  /** Сбой — только лог: при старте агента слои уберутся как осиротевшие. */
  const cleanupLogged = (overlays: Overlays) =>
    cleanup(overlays).pipe(
      withServices,
      Effect.catchTag("OverlayError", (error) =>
        Effect.logWarning("Removing session layers failed", {
          id: overlays.id,
          operation: error.operation,
          error: error.message,
        }),
      ),
    );

  /**
   * Без снятия `volatile` `docker start` не смонтирует слои снова. Сбой — только лог:
   * при старте агент повторит для всех остановленных сессий.
   */
  const keepStopped = (sessionId: string, overlays: Overlays) =>
    markKept(config, sessionId).pipe(
      Effect.andThen(unmarkVolatile(overlays)),
      withServices,
      Effect.catchTag("OverlayError", (error) =>
        Effect.logWarning("Unmarking kept session layers failed", {
          sessionId,
          operation: error.operation,
          error: error.message,
        }),
      ),
    );

  /**
   * Только после `tails.finish`: строки хвостов маскируются при вставке. Лишние секреты
   * в списке — риск и работа `maskSecrets` на каждой строке других сессий.
   * Повторный `removeSecret` (повтор `cleanupOnce`) безопасен.
   */
  const removeSessionSecret = (session: Session) =>
    Effect.serviceOption(LogSink).pipe(
      Effect.map((sink) => {
        if (Option.isNone(sink)) return;
        if (session.password !== undefined)
          sink.value.removeSecret(session.password);
        if (session.masterToken !== undefined)
          sink.value.removeSecret(session.masterToken);
        for (const entry of session.access?.tokens ?? [])
          sink.value.removeSecret(Redacted.value(entry.token));
      }),
    );

  /** `false` — не вышло (лог), `settle` повторит. */
  const cleanupOnce = (session: Session, mode: CleanupMode) =>
    (mode === "remove"
      ? (session.tails?.finish ?? Effect.void).pipe(
          Effect.andThen(removeSessionSecret(session)),
          Effect.andThen(docker.remove(session.name)),
          Effect.andThen(cleanup(session.overlays).pipe(withServices)),
        )
      : (session.tails?.finish ?? Effect.void).pipe(
          Effect.andThen(removeSessionSecret(session)),
          Effect.andThen(docker.stop(session.name, STOP_TIMEOUT_SEC)),
          Effect.andThen(keepStopped(session.sessionId, session.overlays)),
        )
    ).pipe(
      Effect.as(true),
      Effect.catchTag(["DockerError", "OverlayError"], (error) =>
        Effect.logWarning("Session container cleanup failed, retrying", {
          sessionId: session.sessionId,
          container: session.name,
          mode,
          error: error.message,
        }).pipe(Effect.as(false)),
      ),
    );

  /**
   * Первая попытка удалась — сессия уходит из `sessions` до `report`. Нет — `report`
   * сразу с `cleanupPending: true` (игрок видит конец сессии), а сессия остаётся в
   * `sessions`, пока контейнер не уберётся: её называет heartbeat, и оркестратор
   * держит слот (порт и GPU ещё у контейнера).
   * `compatdata/<appId>` в upper слоя apps значит, что Proton создавал префикс:
   * после удаления контейнера в фоне проверяется шаблон префикса игры. У сессии
   * с хранилища игры нет в локальной библиотеке — шаблону не из чего строиться.
   */
  const settle = (session: Session, mode: CleanupMode, report: Outcome) =>
    Effect.gen(function* () {
      const protonUsed =
        mode === "remove" &&
        session.shared === undefined &&
        report._tag === "Stopped" &&
        existsSync(
          join(
            session.overlays.apps.upper,
            "compatdata",
            String(session.appId),
          ),
        );
      const startedAt = yield* Clock.currentTimeMillis;
      let done = yield* cleanupOnce(session, mode);
      if (done) {
        sessions.delete(session.sessionId);
        yield* emit(report);
      } else {
        yield* emit({ ...report, cleanupPending: true });
        let stuck = false;
        while (!done) {
          yield* Effect.sleep(stuck ? CLEANUP_STUCK_RETRY : CLEANUP_RETRY);
          done = yield* cleanupOnce(session, mode);
          const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
          if (
            !done &&
            !stuck &&
            elapsed >= Duration.toMillis(CLEANUP_GIVE_UP)
          ) {
            yield* Effect.logError("session-container-stuck", {
              sessionId: session.sessionId,
              container: session.name,
              mode,
            });
            stuck = true;
          }
        }
        sessions.delete(session.sessionId);
      }
      if (done && protonUsed)
        yield* Effect.forkIn(templates.ensure(session.appId, true), scope);
    }).pipe(
      // Скоуп сессии (с хвостами журналов) закрывается и здесь, не только в
      // lifecycle: adoptSaved вызывает settle напрямую.
      Effect.ensuring(Scope.close(session.scope, Exit.void)),
    );

  const markProfileSaved = (sessionId: string) =>
    Effect.try(() =>
      writeFileSync(profileSavedMarker(config, sessionId), ""),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Writing the profile-saved marker failed", {
          sessionId,
          error: String(error),
        }),
      ),
    );

  /**
   * Порядок: облако → профиль → метка `profile-saved` → stop → `settle` remove → `Stopped`.
   * Профиль не сохранён (в том числе база устарела) — контейнер со слоями остаётся
   * остановленным, следующая сессия получит предыдущую версию профиля.
   */
  const finish = (session: Session) =>
    Effect.gen(function* () {
      session.phase = "stopping";
      const stopRequested = yield* Deferred.isDone(session.stopRequested);
      const reason = stopRequested ? "stopRequested" : "gameExited";
      let cloudSynced = false;
      if (session.gameRunning) {
        // Если игра закрылась сама, итог замеров уже отправил watchGame.
        yield* finalMetrics(session);
        // База облака — прямо перед закрытием игры (всё выгруженное во время игры уже в
        // ней): штатно закрытая игра заставляет Steam выгрузить сохранения
        // («AC Exit»). У своей и EGS-игры облака нет.
        if (!isOwn(session) && !isEgs(session))
          session.cloudBaseline = yield* countCloudEvents(session);
        yield* exec(session, gameCommands(session).closeGame).pipe(
          Effect.flatMap(({ exitCode }) =>
            // У `pkill` и `cg-egs-close` код ≠ 0 значит и «закрывать уже нечего».
            exitCode === 0 || isOwn(session) || isEgs(session)
              ? Effect.void
              : Effect.logWarning("Closing the game failed", {
                  sessionId: session.sessionId,
                  exitCode,
                }),
          ),
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Closing the game failed", {
              sessionId: session.sessionId,
              error: error.message,
            }),
          ),
        );
        // Профиль снимаем только после выхода обёртки `cg-game-exit`.
        if (isOwn(session) || isEgs(session)) yield* awaitGameExit(session);
      }
      if (session.cloudBaseline !== undefined)
        cloudSynced = yield* waitCloud(session, session.cloudBaseline);
      const saved = yield* saveProfile({
        container: session.name,
        userId: session.userId,
        baseVersion: session.baseVersion,
        steamLoginSeeded: session.seeded,
        ...(session.seedPutAt !== undefined
          ? { steamLoginPutAt: session.seedPutAt }
          : {}),
        // Своя игра и EGS-игра шли без Steam: закрывать нечего, параметров запуска нет.
        ...(isOwn(session) || isEgs(session)
          ? { shutdownSteam: false }
          : {
              // Steam уже закрыт: обёртка игры не должна попасть в профиль.
              beforePack: clearLaunchOptions({
                container: session.name,
                appId: session.appId,
              }).pipe(
                Effect.catchTag("SeedError", (error) =>
                  Effect.logWarning(
                    "Restoring the game launch options failed",
                    {
                      sessionId: session.sessionId,
                      error: error.message,
                    },
                  ),
                ),
              ),
              steamLibraries: readSteamLibraries(session.name),
            }),
        ...(session.loginResetAt !== undefined
          ? { steamLoginResetAt: session.loginResetAt }
          : {}),
      }).pipe(withServices, Effect.result);
      const profileSaved = Result.isSuccess(saved);
      const stopped: Outcome = {
        _tag: "Stopped",
        sessionId: session.sessionId,
        cloudSynced,
        profileSaved,
      };
      // До `settle`: с повторами уборки он может идти долго (зависший контейнер).
      yield* Effect.logInfo("Session stopped", {
        sessionId: session.sessionId,
        reason,
        cloudSynced,
        profileSaved,
      });
      if (Result.isFailure(saved)) {
        yield* Effect.logError("profile-unsaved", {
          sessionId: session.sessionId,
          userId: session.userId,
          container: session.name,
          stage: saved.failure.stage,
          error: saved.failure.message,
        });
        yield* settle(session, "stop", stopped);
      } else {
        yield* markProfileSaved(session.sessionId);
        yield* docker.stop(session.name, STOP_TIMEOUT_SEC).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Stopping session container failed", {
              sessionId: session.sessionId,
              error: error.message,
            }),
          ),
        );
        yield* settle(session, "remove", stopped);
      }
    });

  const fail = (session: Session, abort: Abort) =>
    Effect.gen(function* () {
      // После готовности стрима в upper-слоях могут быть несохранённые данные игры.
      const keep = session.phase !== "starting";
      yield* Effect.logError("Session failed", {
        sessionId: session.sessionId,
        reason: abort.reason,
        cause: abort.cause,
      });
      const failed: Outcome = {
        _tag: "Failed",
        sessionId: session.sessionId,
        reason: abort.reason,
      };
      if (keep) {
        yield* Effect.logError("profile-unsaved", {
          sessionId: session.sessionId,
          userId: session.userId,
          container: session.name,
        });
        return yield* settle(session, "stop", failed);
      }
      if (session.created) return yield* settle(session, "remove", failed);
      // Слои с тем же именем могут принадлежать чужому остановленному контейнеру
      // с несохранённым профилем.
      const existing = yield* docker
        .inspect(session.name)
        .pipe(Effect.orElseSucceed(() => "unknown" as const));
      if (existing === undefined) yield* cleanupLogged(session.overlays);
      else
        yield* Effect.logWarning(
          "Leaving a container this session did not create",
          { sessionId: session.sessionId, name: session.name },
        );
      sessions.delete(session.sessionId);
      yield* emit(failed);
    });

  return {
    cleanupLogged,
    keepStopped,
    removeSessionSecret,
    cleanupOnce,
    settle,
    markProfileSaved,
    finish,
    fail,
  };
};

export type Cleanup = ReturnType<typeof makeCleanup>;
