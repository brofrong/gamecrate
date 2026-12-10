// Installer (роль gamestore): установка игры в общую библиотеку без участия
// пользователя. Контейнер образа сессии в режиме установки (`CG_MODE=install`:
// `steam -silent` без запуска игры) с профилем пользователя и overlay-слоями
// поверх клиента Steam и библиотеки; в `steamapps` до старта кладётся заготовка
// манифеста со `StateFlags 1026` — Steam сам ставит игру (и её зависимости) в
// upper. Прогресс — из манифеста (`exec cat`, агент не читает upper
// смонтированного overlay изнутри контейнера), для плавности — ещё и размер
// каталога `downloading` upper-слоя (его агент читает прямо на хосте, не через
// exec). Готово → профиль сохраняется, контейнер и тома удаляются, новые
// приложения переносятся `rename` из upper в библиотеку. Одна установка за раз.
// Он же удаляет игры из библиотеки (`DeleteGame`, `GameRemoval.ts`): установка
// и удаление одной игры не идут одновременно.
import {
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import {
  type AgentReport,
} from "@cg/rpc";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Queue,
  Semaphore,
} from "effect";
import { AgentConfig } from "./config";
import {
  DockerClient,
  type DockerError,
} from "./DockerClient";
import { FreeSpace } from "./DiskSpace";
import {
  findEgsGame,
} from "./egs/EgsGames";
import {
  emptyTrash,
  moveToTrash,
  planEgsRemoval,
  planRemoval,
  removalError,
  TrashMoveError,
} from "./GameRemoval";
import { isValidId } from "./ids";
import {
  holdName,
  INSTALL_CLIENT_DIR,
  installLayers,
} from "./Overlay";
import { PrefixTemplates } from "./PrefixTemplate";
import { parseAppManifest } from "./steam/vdf";
import {
  deleteReasons,
  INSTALL_LABEL,
  type InstallerShape,
  type InstallGame,
  type InstallState,
  installReasons,
} from "./installer/common";
import {
  DownloadingBytes,
  isMissing,
} from "./installer/disk";
import { makeEgsPipeline } from "./installer/egs";
import { makeSteamPipeline } from "./installer/steam";
import { makePipeline, type Services } from "./installer/pipeline";

export {
  deleteReasons,
  INSTALL_LABEL,
  INSTALL_POLL,
  INSTALL_PROGRESS_LOG_EVERY,
  type InstallerShape,
  installReasons,
  STALL_TIMEOUT,
} from "./installer/common";
export {
  applyPromotion,
  DownloadingBytes,
  type DownloadingBytesShape,
  downloadingBytes,
  planPromotion,
  type Promotion,
  type PromotionPlan,
} from "./installer/disk";
export {
  componentProgress,
  installContainerName,
  installSpec,
  manifestPath,
  stubManifest,
} from "./installer/steamSpec";

/** Разбор манифеста перенесён в `steam/vdf.ts` (его читает и `PrefixTemplate`). */
export { parseAppManifest };

const make = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const docker = yield* DockerClient;
  const freeSpace = yield* FreeSpace;
  const measureDownloading = yield* DownloadingBytes;
  const templates = yield* PrefixTemplates;
  const scope = yield* Effect.scope;
  const services = yield* Effect.context<Services>();
  const withServices = <A, E>(effect: Effect.Effect<A, E, Services>) =>
    Effect.provideContext(effect, services);
  const reports = yield* Queue.unbounded<AgentReport>();
  const emit = (report: AgentReport) =>
    Queue.offer(reports, report).pipe(Effect.asVoid);
  const failed = (jobId: string, reason: string) =>
    emit({ _tag: "InstallFailed", jobId, reason });
  const state: InstallState = { current: undefined };
  const clearTrash = emptyTrash.pipe(
    Effect.provideService(AgentConfig, config),
    Effect.provideService(DockerClient, docker),
  );
  const pipeline = makePipeline({
    docker,
    templates,
    withServices,
    state,
    emit,
  });
  const { cleanupLogged } = pipeline;
  const egs = makeEgsPipeline({
    config,
    docker,
    freeSpace,
    scope,
    state,
    emit,
    failed,
    clearTrash,
    pipeline,
  });
  const steam = makeSteamPipeline({
    config,
    docker,
    freeSpace,
    measureDownloading,
    scope,
    withServices,
    state,
    emit,
    failed,
    pipeline,
  });

  const install = (command: InstallGame) =>
    Effect.gen(function* () {
      if (
        !isValidId(command.jobId) ||
        !isValidId(command.userId) ||
        !Number.isSafeInteger(command.appId) ||
        command.appId <= 0
      ) {
        // Docker не трогаем: значения уходят в имена, тома и пути.
        yield* Effect.logError("Rejected invalid InstallGame", {
          jobId: command.jobId,
          appId: command.appId,
        });
        return yield* failed(command.jobId, installReasons.invalidCommand);
      }
      if (state.current !== undefined) {
        if (state.current.jobId === command.jobId)
          return yield* Effect.logInfo("InstallGame for the running job", {
            jobId: command.jobId,
          });
        yield* Effect.logWarning("Installer busy", {
          jobId: command.jobId,
          running: state.current.jobId,
        });
        return yield* failed(command.jobId, installReasons.busy);
      }
      if (command.egs !== undefined)
        return yield* egs.start(command, command.egs);
      return yield* steam.start(command);
    });

  const cancel = (jobId: string) =>
    Effect.gen(function* () {
      if (!isValidId(jobId))
        return yield* Effect.logError(
          "Ignored CancelInstall with an invalid jobId",
          { jobId },
        );
      if (state.current?.jobId === jobId) {
        if (state.current.phase === "finishing")
          return yield* Effect.logInfo(
            "CancelInstall after the download finished: completing",
            { jobId },
          );
        yield* Deferred.succeed(state.current.cancelRequested, undefined);
        return;
      }
      // Неизвестная задача (уже закончилась или не начиналась): оркестратору
      // нужен итог — установки здесь нет.
      yield* failed(jobId, installReasons.cancelled);
    });

  /**
   * Установки прошлого запуска агента не продолжаются: контейнеры `cg.install`,
   * их тома и каталоги `<INSTALL_SCRATCH_DIR>/<jobId>` (apps) и
   * `<SCRATCH_DIR>/.install/<jobId>` (клиент) удаляются (оркестратор пометит
   * задачи failed по `installs`). Каталоги сессий `<SCRATCH_DIR>/<id>` не
   * читаются и не трогаются.
   *
   * EGS (`egsScratchDir`, `<INSTALL_SCRATCH_DIR>/egs-<jobId>`) отдельного
   * кода здесь не требует: `egs-<jobId>` проходит `isValidId` (дефис
   * разрешён), попадает в `ids` тем же циклом `readdirSync` по
   * `installScratchDir`, и `cleanupLogged(installLayers(config, id))` ниже
   * для такого `id` лишь удаляет несуществующие overlay-тома (404 —
   * допустимо) и каталог `<root>/egs-<jobId>` от root — тот самый scratch
   * EGS. Контейнеры-установщики EGS (если остались) убираются общим циклом
   * по метке `cg.install` выше — её значение у EGS то же, что и у Steam:
   * голый `jobId`, без префикса `egs-` (он есть только у имени каталога
   * scratch, не у метки).
   */
  const reconcile = Effect.gen(function* () {
    const ids = new Set<string>();
    for (const container of yield* docker.listByLabel(INSTALL_LABEL)) {
      yield* Effect.logInfo("Removing leftover installer container", {
        name: container.name,
      });
      yield* docker.remove(container.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing leftover installer failed", {
            name: container.name,
            error: error.message,
          }),
        ),
      );
      const id = container.labels[INSTALL_LABEL] ?? "";
      if (isValidId(id)) ids.add(id);
    }
    for (const volume of yield* docker.listVolumes(INSTALL_LABEL)) {
      const id = volume.labels[INSTALL_LABEL] ?? "";
      if (isValidId(id)) ids.add(id);
    }
    const roots = [
      Option.getOrElse(config.installScratchDir, () => ""),
      join(config.scratchDir, INSTALL_CLIENT_DIR),
    ];
    for (const root of roots) {
      const dirs = yield* Effect.try(() =>
        readdirSync(root, { withFileTypes: true }),
      ).pipe(
        Effect.catch((error) =>
          (isMissing(error)
            ? Effect.void
            : Effect.logWarning("Reading an install scratch dir failed", {
                dir: root,
                error: String(error),
              })
          ).pipe(Effect.as([])),
        ),
      );
      for (const dir of dirs)
        if (dir.isDirectory() && isValidId(dir.name)) ids.add(dir.name);
    }
    for (const id of ids) {
      yield* Effect.logInfo("Removing leftover install layers", { jobId: id });
      const overlays = installLayers(config, id);
      // Агент мог упасть посреди старта: тома держит помощник hold (иначе 409).
      yield* docker.remove(holdName(overlays)).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing helper container failed", {
            name: holdName(overlays),
            error: error.message,
          }),
        ),
      );
      yield* cleanupLogged(overlays);
    }
  });

  /** Удаления игр и очистка корзины — по одному (общие корзина и помощник). */
  const removals = yield* Semaphore.make(1);
  /**
   * `appId`, для которых уже идёт `removeGame` (ждут семафор `removals` или
   * выполняются): повторная `DeleteGame` для того же приложения (оркестратор
   * повторяет недоставленную команду после переподключения) не запускает
   * второе удаление — результат первого отвечает и на неё.
   */
  const pendingDeletes = new Set<number>();
  const deleteFailed = (appId: number, reason: string) =>
    emit({ _tag: "GameDeleteFailed", appId, reason });

  /**
   * Манифест и каталоги игры (включая шаблон префикса `compatdata/<appId>`,
   * см. `GameRemoval.planRemoval`) — `rename` в корзину (игра сразу пропадает
   * из библиотеки), затем корзина очищается. Установка той же игры — отказ:
   * её перенос в библиотеку столкнулся бы с удалением; живой контейнер с
   * `cg.app=<appId>` (сессия или установщик) — тоже отказ (защита от гонки
   * с устаревшей проверкой api/оркестратора); сборка шаблона префикса для
   * этой игры (`PrefixTemplates.building`) — тоже отказ, до переноса в
   * корзину.
   *
   * Оркестратор по `GameDeleted` убирает игру, по `GameDeleteFailed` считает
   * её установленной — поэтому итог отражает, видит ли Steam игру: перенос
   * удался — `GameDeleted`, даже если корзину очистить не вышло (только
   * предупреждение: её дочистит следующее удаление или старт агента); перенос
   * сорвался и откатился — `GameDeleteFailed`; откат тоже не удался (манифеста
   * в `steamapps` уже нет) — `GameDeleted` с ошибкой в логе.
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
      // Защита от гонки с оркестратором (его сессия/задача может быть
      // устаревшими данными в БД): живой контейнер с меткой `cg.app` — игра
      // ещё запущена (сессия или сам установщик), как и проверяет
      // `PrefixTemplate.ts` перед переносом шаблона префикса.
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
      // Сборка шаблона префикса (`PrefixTemplate.ts`) пишет в
      // `compatdata/<appId>` до самого переноса — убирать его в это время
      // нельзя (собьёт сборку или унесёт в корзину то, что Proton ещё пишет).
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
      // Манифест уже в корзине — по контракту (`GameDeleted`/`GameDeleteFailed`
      // отражают, видит ли Steam игру) это GameDeleted при любом исходе
      // очистки корзины, включая дефект (не только ожидаемую
      // `GameRemovalError`): дочистит следующее удаление или старт агента.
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
          Effect.ensuring(Effect.sync(() => void pendingDeletes.delete(appId))),
        ),
        scope,
      );
    });

  yield* reconcile;
  // Корзина прошлого запуска (агент упал посреди очистки) — в фоне: удаление
  // десятков ГБ не должно задерживать подключение агента.
  yield* Effect.forkIn(
    clearTrash.pipe(
      Effect.catchTag("GameRemovalError", (error) =>
        Effect.logWarning("Emptying the library trash failed", {
          error: error.message,
        }),
      ),
      removals.withPermit,
    ),
    scope,
  );

  return {
    install,
    cancel,
    deleteGame,
    running: () => (state.current === undefined ? [] : [state.current.jobId]),
    reports,
  } satisfies InstallerShape;
});

/**
 * Агент без роли gamestore: установок и удалений не ведёт, команды — защитный
 * отказ.
 */
const disabled = Effect.gen(function* () {
  const reports = yield* Queue.unbounded<AgentReport>();
  return {
    install: (command) =>
      Effect.logWarning("InstallGame on an agent without role gamestore", {
        jobId: command.jobId,
      }).pipe(
        Effect.andThen(
          Queue.offer(reports, {
            _tag: "InstallFailed",
            jobId: command.jobId,
            reason: installReasons.notGamestore,
          }),
        ),
        Effect.asVoid,
      ),
    cancel: (jobId) =>
      Effect.logWarning("CancelInstall on an agent without role gamestore", {
        jobId,
      }),
    deleteGame: (appId) =>
      Effect.logWarning("DeleteGame on an agent without role gamestore", {
        appId,
      }).pipe(
        Effect.andThen(
          Queue.offer(reports, {
            _tag: "GameDeleteFailed",
            appId,
            reason: deleteReasons.notGamestore,
          }),
        ),
        Effect.asVoid,
      ),
    running: () => [],
    reports,
  } satisfies InstallerShape;
});

export class Installer extends Context.Service<Installer, InstallerShape>()(
  "@cg/agent/Installer",
) {
  /**
   * С ролью gamestore — убирает установки прошлого запуска (Docker недоступен —
   * ошибка слоя) и принимает команды; без неё — только отказывает.
   */
  static readonly layer: Layer.Layer<Installer, DockerError, Services> =
    Layer.effect(
      Installer,
      Effect.gen(function* () {
        const config = yield* AgentConfig;
        return config.roles.includes("gamestore")
          ? yield* make
          : yield* disabled;
      }),
    );
}
