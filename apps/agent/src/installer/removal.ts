import { join } from "node:path";
import type { AgentReport } from "@cg/rpc";
import { Clock, Effect, Option, type Scope, Semaphore } from "effect";
import type { AgentConfigValues } from "../config";
import type { DockerClientShape } from "../DockerClient";
import { findEgsGame } from "../egs/EgsGames";
import {
  type GameRemovalError,
  moveToTrash,
  planEgsRemoval,
  planRemoval,
  removalError,
  TrashMoveError,
} from "../GameRemoval";
import type { PrefixTemplatesShape } from "../PrefixTemplate";
import { deleteReasons, type InstallState } from "./common";

export interface RemovalDeps {
  readonly config: AgentConfigValues;
  readonly docker: DockerClientShape;
  readonly templates: PrefixTemplatesShape;
  /** Скоуп сервиса: в нём живут фоновые удаления. */
  readonly scope: Scope.Scope;
  readonly state: InstallState;
  readonly emit: (report: AgentReport) => Effect.Effect<void>;
  readonly clearTrash: Effect.Effect<void, GameRemovalError>;
}

export const makeRemoval = (deps: RemovalDeps) =>
  Effect.gen(function* () {
    const { config, docker, templates, scope, state, emit, clearTrash } = deps;
    /** Удаления игр и очистка корзины — по одному (общие корзина и помощник). */
    const removals = yield* Semaphore.make(1);
    /**
     * Оркестратор повторяет недоставленную `DeleteGame` после переподключения: второе
     * удаление не запускаем, итог первого отвечает и на повтор.
     */
    const pendingDeletes = new Set<number>();
    const deleteFailed = (appId: number, reason: string) =>
      emit({ _tag: "GameDeleteFailed", appId, reason });

    /**
     * `rename` в корзину убирает игру из библиотеки сразу, очистка корзины идёт потом.
     * Отказ при установке той же игры (её перенос в библиотеку столкнулся бы с
     * удалением), живом контейнере с `cg.app` и сборке шаблона префикса.
     *
     * По `GameDeleteFailed` оркестратор считает игру установленной, поэтому итог
     * отражает, видит ли Steam игру: сбой очистки корзины и неудавшийся откат
     * переноса (манифеста в `steamapps` уже нет) — всё равно `GameDeleted`.
     */
    const removeGame = (appId: number) =>
      Effect.gen(function* () {
        if (state.current?.appId === appId) {
          yield* Effect.logWarning("DeleteGame while the app is installing", {
            appId,
            jobId: state.current.jobId,
          });
          return yield* deleteFailed(appId, deleteReasons.installing);
        }
        let plan = yield* Effect.try({
          try: () => planRemoval(join(config.libraryDir, "steamapps"), appId),
          catch: removalError,
        });
        if (plan === undefined) {
          const egsGame = findEgsGame(config, appId);
          if (Option.isSome(egsGame))
            plan = yield* Effect.try({
              try: () =>
                planEgsRemoval(
                  join(config.libraryDir, "steamapps"),
                  appId,
                  egsGame.value.dir,
                ),
              catch: removalError,
            });
        }
        if (plan === undefined) {
          yield* Effect.logInfo("DeleteGame: app is not in the library", {
            appId,
          });
          return yield* emit({ _tag: "GameDeleted", appId });
        }
        // Сессии и задачи в БД оркестратора могут быть устаревшими: живой контейнер
        // с `cg.app` (сессия или установщик) значит, что игра ещё запущена.
        const running = yield* docker
          .listByLabel("cg.app")
          .pipe(Effect.mapError(removalError));
        if (
          running.some(
            (container) => container.labels["cg.app"] === String(appId),
          )
        ) {
          yield* Effect.logWarning(
            "DeleteGame while a container for the app is running",
            { appId },
          );
          return yield* deleteFailed(appId, deleteReasons.running);
        }
        // Сборка шаблона пишет в `compatdata/<appId>` до самого переноса: удаление
        // сбило бы её или унесло в корзину то, что Proton ещё пишет.
        if (templates.building(appId)) {
          yield* Effect.logWarning(
            "DeleteGame while the prefix template is building",
            { appId },
          );
          return yield* deleteFailed(appId, deleteReasons.templateBuilding);
        }
        const stamp = String(yield* Clock.currentTimeMillis);
        const moved = yield* Effect.try({
          try: () => moveToTrash(plan, config.libraryDir, stamp),
          catch: (error) =>
            error instanceof TrashMoveError ? error : removalError(error),
        });
        yield* Effect.logInfo("Game moved to trash", { appId, moved });
        // Манифест уже в корзине: `GameDeleted` при любом исходе очистки, включая
        // дефект. Корзину дочистит следующее удаление или старт агента.
        yield* clearTrash.pipe(
          Effect.catchTag("GameRemovalError", (error) =>
            Effect.logWarning("Emptying the library trash failed", {
              appId,
              error: error.message,
            }),
          ),
          Effect.catchDefect((defect) =>
            Effect.logWarning("Emptying the library trash failed", {
              appId,
              defect: String(defect),
            }),
          ),
        );
        yield* Effect.logInfo("Game deleted", { appId });
        yield* emit({ _tag: "GameDeleted", appId });
      }).pipe(
        Effect.catchTag("TrashMoveError", (error) =>
          error.restored
            ? Effect.logError("DeleteGame failed, game restored", {
                appId,
                error: error.message,
              }).pipe(Effect.andThen(deleteFailed(appId, error.message)))
            : Effect.logError(
                "DeleteGame failed and could not be rolled back; the manifest stays in the trash",
                { appId, error: error.message },
              ).pipe(Effect.andThen(emit({ _tag: "GameDeleted", appId }))),
        ),
        Effect.catchTag("GameRemovalError", (error) =>
          Effect.logError("DeleteGame failed", {
            appId,
            error: error.message,
          }).pipe(Effect.andThen(deleteFailed(appId, error.message))),
        ),
        Effect.catchDefect((defect) =>
          Effect.logError("DeleteGame failed", { appId, defect }).pipe(
            Effect.andThen(deleteFailed(appId, String(defect))),
          ),
        ),
        removals.withPermit,
      );

    const deleteGame = (appId: number) =>
      Effect.gen(function* () {
        if (!Number.isSafeInteger(appId) || appId <= 0) {
          // Значение уходит в путь манифеста.
          yield* Effect.logError("Rejected invalid DeleteGame", { appId });
          return yield* deleteFailed(appId, deleteReasons.invalidCommand);
        }
        if (pendingDeletes.has(appId)) {
          yield* Effect.logInfo("DeleteGame dropped: already removing", {
            appId,
          });
          return;
        }
        pendingDeletes.add(appId);
        yield* Effect.logInfo("DeleteGame accepted", { appId });
        yield* Effect.forkIn(
          removeGame(appId).pipe(
            Effect.ensuring(
              Effect.sync(() => void pendingDeletes.delete(appId)),
            ),
          ),
          scope,
        );
      });

    // Корзина прошлого запуска (агент упал посреди очистки).
    const clearLeftoverTrash = clearTrash.pipe(
      Effect.catchTag("GameRemovalError", (error) =>
        Effect.logWarning("Emptying the library trash failed", {
          error: error.message,
        }),
      ),
      removals.withPermit,
    );

    return { deleteGame, clearLeftoverTrash };
  });
