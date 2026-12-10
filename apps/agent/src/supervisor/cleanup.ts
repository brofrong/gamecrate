// Конец сессии: сохранить профиль, убрать или оставить контейнер со слоями,
// повторять зависшую уборку и сообщить итог.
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
  cloudCount,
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
  Pick<Checks, "exec" | "cloudCount" | "awaitGameExit"> &
  Pick<Metrics, "finalMetrics"> &
  Pick<Watchers, "waitCloud">) => {
  /** Убрать слои; не вышло — только лог (при старте агента уберутся как осиротевшие). */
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
   * Контейнер остановлен и остаётся вместе со слоями: снять с них метку
   * `volatile`, чтобы `docker start` смонтировал их снова. Не вышло — только лог
   * (при старте агент повторит для всех остановленных сессий).
   */
  const keepStopped = (sessionId: string, overlays: Overlays) =>
    unmarkVolatile(overlays).pipe(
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
   * Убрать пароль сессии, главный ключ Selkies и токены владельца из
   * маскирования (`LogSink.removeSecret`) — после `tails.finish` они больше
   * не нужны (строки уже маскированы при вставке), а держать их в списке
   * секретов — лишний риск и лишняя работа `maskSecrets` на каждой будущей
   * строке другой сессии (итоговое ревью, Important I3; задача 4 — тот же
   * принцип для `masterToken`/`access.tokens`).
   * Нет сервиса логов, или у сессии не было известного секрета — no-op;
   * `removeSecret` сам по себе не падает на повторном вызове (retry `cleanupOnce`).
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

  /**
   * Одна попытка убрать контейнер (`CleanupMode`); `false` — не вышло (лог).
   * `remove`: `rm -f` (kill + remove) → тома и scratch; `stop`: штатный `stop`
   * → снять `volatile` со слоёв (сбой этого — только лог, см. `keepStopped`).
   */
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
   * Конец сессии: убрать контейнер (`mode`) и сообщить итог `report`. Первая
   * попытка удалась — сессия уходит из `sessions`, затем `report`. Нет —
   * `report` сразу с `cleanupPending: true` (игрок видит конец сессии), а
   * попытки повторяются каждые `CLEANUP_RETRY`, после `CLEANUP_GIVE_UP` — лог
   * `session-container-stuck` (один раз) и попытки каждые `CLEANUP_STUCK_RETRY`,
   * пока контейнер не уберётся: всё это время сессия в `sessions` — её называет
   * heartbeat, и оркестратор держит слот (порт и GPU ещё у контейнера).
   * Убрали — сессия уходит из `sessions`, ближайший heartbeat без неё выпускает
   * слот. Proton создавал префикс игры (`compatdata/<appId>` в upper слоя apps)
   * и контейнер удалён после `Stopped` — в фоне проверяется шаблон префикса этой
   * игры (`PrefixTemplates.ensure`: нет или устарел — собрать).
   */
  const settle = (session: Session, mode: CleanupMode, report: Outcome) =>
    Effect.gen(function* () {
      const protonUsed =
        mode === "remove" &&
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
        yield* Effect.forkIn(templates.ensure(session.appId), scope);
    }).pipe(
      // Закрыть собственный скоуп сессии на любом исходе — форкнутые в него
      // хвосты журналов останавливаются вместе с ним (ревью Task 6, Issue
      // #2), в т.ч. на пути adoptSaved, который вызывает settle напрямую,
      // минуя lifecycle.
      Effect.ensuring(Scope.close(session.scope, Exit.void)),
    );

  /** Метка `profile-saved`; не записалась — только предупреждение. */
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
   * Остановка: облако (если игра шла) → профиль → метка `profile-saved` →
   * штатный stop (его сбой — только лог) → `settle` в режиме `remove` (контейнер
   * и слои) → `Stopped`. Профиль не сохранён (в том числе коммит отклонён: база
   * устарела) — `settle` в режиме `stop`: контейнер только останавливается и
   * вместе со слоями остаётся (`profile-unsaved` в логе), следующая сессия
   * получит предыдущую версию профиля. Зависшую остановку повторяет `settle`.
   * Своя игра: без облака и без Steam — закрыть игру и сразу снять профиль.
   */
  const finish = (session: Session) =>
    Effect.gen(function* () {
      session.phase = "stopping";
      // Явная остановка (StopSession подхвачен гонкой) против игры, которая
      // вышла сама (watchGame завершился первым) — для лога.
      const stopRequested = yield* Deferred.isDone(session.stopRequested);
      const reason = stopRequested ? "stopRequested" : "gameExited";
      let cloudSynced = false;
      if (session.gameRunning) {
        // Остановка посреди игры — итог замеров (игра закрылась сама — его уже
        // отправил watchGame).
        yield* finalMetrics(session);
        // StopSession посреди игры: база — прямо перед SIGTERM (всё выгруженное
        // во время игры уже в ней), затем закрыть игру штатно, тогда Steam выгрузит
        // сохранения («AC Exit»). У своей игры и у EGS-игры облака нет.
        if (!isOwn(session) && !isEgs(session))
          session.cloudBaseline = yield* cloudCount(session);
        yield* exec(session, gameCommands(session).closeGame).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Closing the game failed", {
              sessionId: session.sessionId,
              error: error.message,
            }),
          ),
        );
        // Своя игра дописывает сохранения по SIGTERM; EGS-игру `cg-egs-close`
        // просто прибивает (`wineserver -k`), без гарантии сохранения. В обоих
        // случаях профиль снимаем только после выхода обёртки `cg-game-exit`.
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

  /**
   * Сбой: контейнер и слои убрать (слот и UDP-порт свободны), затем `Failed`.
   * После готовности стрима пользователь мог играть: такой контейнер только
   * останавливается и остаётся вместе со слоями. Зависшую уборку повторяет `settle`.
   */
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
      // Слои убираем, только если контейнера с этим именем нет вовсе: иначе
      // они его (например, остановленного с несохранённым профилем).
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
