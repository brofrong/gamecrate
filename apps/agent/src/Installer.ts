// Роль gamestore. Одна установка за раз; установка и удаление одной игры не идут
// одновременно.
import { join } from "node:path";
import type { AgentReport } from "@cg/rpc";
import { Context, Deferred, Effect, Layer, Queue } from "effect";
import { AgentConfig } from "./config";
import { DockerClient, type DockerError } from "./DockerClient";
import { FreeSpace } from "./DiskSpace";
import { emptyTrash } from "./GameRemoval";
import { isValidId } from "./ids";
import { PrefixTemplates } from "./PrefixTemplate";
import { sharedPath, sharedStatus } from "./SharedLibrary";
import { parseAppManifest } from "./steam/vdf";
import {
  deleteReasons,
  type InstallerShape,
  type InstallGame,
  type InstallState,
  installReasons,
} from "./installer/common";
import { DownloadingBytes, updateLibraryOnLaunch } from "./installer/disk";
import { makeEgsPipeline } from "./installer/egs";
import { makePipeline, type Services } from "./installer/pipeline";
import { makeReconcile } from "./installer/reconcile";
import { makeRemoval } from "./installer/removal";
import { makeSharedPublish } from "./installer/shared";
import { makeSteamPipeline } from "./installer/steam";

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

/** Разбор манифеста живёт в `steam/vdf.ts`: его читает и `PrefixTemplate`. */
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
    config,
    docker,
    templates,
    withServices,
    state,
    emit,
  });
  const { cleanupLogged } = pipeline;
  const sharedPublish = makeSharedPublish({ config, scope, emit, clearTrash });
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
    sharedPublish,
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
    sharedPublish,
  });

  /** Общий режим: хранилище должно отвечать уже сейчас, иначе скачанное некуда деть. */
  const sharedRejection = (command: InstallGame) =>
    Effect.gen(function* () {
      if (command.shared === undefined) return undefined;
      const runtimes = command.shared.runtimes;
      if ((yield* sharedStatus(config)) !== "ready")
        return installReasons.publish;
      try {
        for (const path of runtimes) sharedPath(config, path);
      } catch {
        return installReasons.invalidCommand;
      }
      return undefined;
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
      const rejected = yield* sharedRejection(command);
      if (rejected !== undefined) {
        yield* Effect.logError("Rejected shared InstallGame", {
          jobId: command.jobId,
          reason: rejected,
        });
        return yield* failed(command.jobId, rejected);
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
        if (state.current.phase === "finishing") {
          // Общий режим: отмена пока место не выделено (до или во время ожидания).
          if (state.current.shared !== undefined) {
            const grantIsPending =
              state.current.publishGrant !== undefined &&
              !(yield* Deferred.isDone(state.current.publishGrant));
            if (state.current.publishGrant === undefined || grantIsPending) {
              yield* Deferred.succeed(state.current.cancelRequested, undefined);
              return;
            }
          }
          return yield* Effect.logInfo(
            "CancelInstall after the download finished: completing",
            { jobId },
          );
        }
        yield* Deferred.succeed(state.current.cancelRequested, undefined);
        return;
      }
      // Неизвестная задача: оркестратору всё равно нужен итог.
      yield* failed(jobId, installReasons.cancelled);
    });

  const publish = (jobId: string) =>
    Effect.gen(function* () {
      const grant =
        state.current?.jobId === jobId ? state.current.publishGrant : undefined;
      if (grant === undefined)
        return yield* Effect.logInfo("PublishInstall for no waiting job", {
          jobId,
        });
      yield* Deferred.succeed(grant, undefined);
    });

  const reconcile = makeReconcile({ config, docker, cleanupLogged });
  const { deleteGame, clearLeftoverTrash } = yield* makeRemoval({
    config,
    docker,
    templates,
    scope,
    state,
    emit,
    clearTrash,
  });

  yield* reconcile;
  yield* Effect.try(() =>
    updateLibraryOnLaunch(join(config.libraryDir, "steamapps")),
  ).pipe(
    Effect.flatMap((appIds) =>
      appIds.length === 0
        ? Effect.void
        : Effect.logInfo("Library games are now updated on launch only", {
            appIds,
          }),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Changing the library update behaviour failed", {
        error: String(error),
      }),
    ),
  );
  // Корзина прошлого запуска (агент упал посреди очистки) — в фоне: удаление
  // десятков ГБ не должно задерживать подключение агента.
  yield* Effect.forkIn(clearLeftoverTrash, scope);

  return {
    install,
    cancel,
    deleteGame,
    running: () => (state.current === undefined ? [] : [state.current.jobId]),
    publish,
    reports,
  } satisfies InstallerShape;
});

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
    publish: (jobId) =>
      Effect.logWarning("PublishInstall on an agent without role gamestore", {
        jobId,
      }),
    reports,
  } satisfies InstallerShape;
});

export class Installer extends Context.Service<Installer, InstallerShape>()(
  "@cg/agent/Installer",
) {
  /** Docker недоступен при уборке установок прошлого запуска — ошибка слоя. */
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
