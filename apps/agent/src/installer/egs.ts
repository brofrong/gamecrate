// Legendary хранит настройки в `.cg-egs` игры: без профиля, посева входа и overlay,
// каталог просто биндится под `/install`.
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { rm as rmAsync } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type AgentReport,
  type EgsInstall,
  epicInstallLoginReason,
} from "@cg/rpc";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Option,
  type Redacted,
  type Scope,
} from "effect";
import { AgentConfig, type AgentConfigValues } from "../config";
import {
  DockerClient,
  type DockerClientShape,
  type DockerError,
  isGone,
} from "../DockerClient";
import type { FreeSpaceShape } from "../DiskSpace";
import { makeRoom } from "../supervisor/keptSessions";
import {
  EGS_APP_FILE,
  EGS_STALL_AFTER,
  EGS_STALL_KILL_CMD,
  egsGameDir,
  egsGamesDir,
  egsInstallContainerName,
  egsInstallSpec,
  egsScratchDir,
  parseLegendaryLine,
  putExchangeCode,
} from "../egs/EgsGames";
import {
  type GameRemovalError,
  planEgsRemoval,
  TRASH_DIR,
} from "../GameRemoval";
import { isValidId } from "../ids";
import { EGS_PROTON_BUILD } from "../PrefixTemplate";
import {
  Abort,
  INSTALL_POLL,
  type InstallGame,
  type InstallJob,
  type InstallState,
  installReasons,
} from "./common";
import { abortWith, type Pipeline } from "./pipeline";
import {
  egsSharedPlan,
  type SharedInstall,
  type SharedPublish,
  type SharedResult,
} from "./shared";

export interface EgsJob extends InstallJob {
  readonly appName: string;
  /** Одноразовый код входа Legendary (секрет — распаковывается только при `putArchive`). */
  readonly exchangeCode: Redacted.Redacted<string>;
  readonly update: boolean;
  readonly shared: SharedInstall | undefined;
}

export interface EgsPipelineDeps {
  readonly config: AgentConfigValues;
  readonly docker: DockerClientShape;
  readonly freeSpace: FreeSpaceShape;
  /** Скоуп сервиса: в нём живут фоновые установки. */
  readonly scope: Scope.Scope;
  readonly state: InstallState;
  readonly emit: (report: AgentReport) => Effect.Effect<void>;
  readonly failed: (jobId: string, reason: string) => Effect.Effect<void>;
  readonly clearTrash: Effect.Effect<void, GameRemovalError>;
  readonly pipeline: Pipeline;
  readonly sharedPublish: SharedPublish;
}

export const makeEgsPipeline = (deps: EgsPipelineDeps) => {
  const { config, docker, freeSpace, scope, state, emit, failed, clearTrash } =
    deps;
  const {
    release,
    enterFinishing,
    stopAndRemove,
    removeContainer,
    ensureTemplate,
    runLifecycle,
  } = deps.pipeline;

  /**
   * Порядок: контейнер → код обмена → старт; этап `login` сразу после старта —
   * Legendary входит первым делом. Каталог scratch `install` заводится заранее:
   * несуществующий каталог бинда Docker создаёт от root, агенту потом не удалить.
   */
  const downloadEgs = (job: EgsJob) =>
    Effect.gen(function* () {
      yield* emit({
        _tag: "InstallStage",
        jobId: job.jobId,
        stage: "preparing",
      });
      const startFailed = abortWith(installReasons.dockerStart);
      if (!job.update)
        yield* Effect.try({
          try: () =>
            mkdirSync(egsScratchDir(config, job.jobId), { recursive: true }),
          catch: startFailed,
        });
      yield* docker
        .create(egsInstallSpec(config, job))
        .pipe(Effect.mapError(startFailed));
      // Секрет распаковывается только здесь, прямо в тело запроса Docker: ни в env
      // контейнера, ни в лог или ошибку он не попадает.
      yield* putExchangeCode(docker, job.name, job.exchangeCode).pipe(
        Effect.mapError(startFailed),
      );
      yield* docker.start(job.name).pipe(Effect.mapError(startFailed));
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "login" });
      return yield* watchEgs(job);
    });

  /**
   * `docker logs` отдаёт весь лог при каждом вызове, поэтому смещение ведём сами;
   * stdout и stderr идут вперемешку (Legendary 0.21.1 пишет прогресс в stderr).
   * `Done` не завершает опрос: итог решает код выхода, когда EXIT-ловушка скрипта
   * уже разлогинилась. `3` — отказ входа, `0` с `Done` — готово, иначе общий отказ
   * (три попытки `cg-egs-install` без маркера или упал сам Legendary).
   * Без роста `downloadedBytes` дольше `EGS_STALL_AFTER` — одна попытка прервать
   * закачку на окно.
   */
  const watchEgs = (job: EgsJob) =>
    Effect.gen(function* () {
      let offset = 0;
      let bytesTotal: number | undefined;
      let bytesDownloaded = 0;
      let lastReported: string | undefined;
      let downloadStarted = false;
      let lastGrowAt: number | undefined;
      let doneResult: { version: string; sizeBytes: number } | undefined;

      const readChunk = () =>
        Effect.gen(function* () {
          const text = yield* docker.logs(job.name).pipe(
            Effect.catchIf(isGone, (cause) =>
              Effect.fail(
                new Abort({ reason: installReasons.containerGone, cause }),
              ),
            ),
            Effect.catchTag("DockerError", (error: DockerError) =>
              Effect.logWarning("Reading the EGS installer log failed", {
                jobId: job.jobId,
                error: error.message,
              }).pipe(Effect.as(undefined)),
            ),
          );
          if (text === undefined) return;
          const chunk = text.slice(offset);
          offset = text.length;
          for (const line of chunk.split("\n")) {
            const event = parseLegendaryLine(line);
            if (event === undefined) continue;
            if (event._tag === "Done") {
              doneResult = {
                version: event.version,
                sizeBytes: event.sizeBytes,
              };
            } else if (event._tag === "Size") {
              bytesTotal = event.downloadBytes;
              if (!downloadStarted) {
                downloadStarted = true;
                // Окно простоя — от первой `Size`: иначе ожидание входа и метаданных
                // съест окно, и первый же `pkill` убьёт здоровую закачку.
                lastGrowAt = yield* Clock.currentTimeMillis;
                yield* emit({
                  _tag: "InstallStage",
                  jobId: job.jobId,
                  stage: "downloading",
                });
              }
            } else if (event._tag === "Progress") {
              if (event.downloadedBytes > bytesDownloaded)
                lastGrowAt = yield* Clock.currentTimeMillis;
              bytesDownloaded = event.downloadedBytes;
              const total = bytesTotal ?? bytesDownloaded;
              const key = `${bytesDownloaded}/${total}`;
              if (key !== lastReported) {
                lastReported = key;
                yield* emit({
                  _tag: "InstallProgress",
                  jobId: job.jobId,
                  bytesDownloaded,
                  bytesTotal: total,
                });
              }
            }
          }
        });

      while (true) {
        yield* readChunk();
        const now = yield* Clock.currentTimeMillis;
        if (
          downloadStarted &&
          lastGrowAt !== undefined &&
          now - lastGrowAt >= Duration.toMillis(EGS_STALL_AFTER)
        ) {
          yield* docker.exec(job.name, EGS_STALL_KILL_CMD).pipe(
            Effect.catchTag("DockerError", (error) =>
              Effect.logWarning(
                "Interrupting the stalled EGS download failed",
                {
                  jobId: job.jobId,
                  error: error.message,
                },
              ),
            ),
          );
          // Новое окно: если зависание продолжится, попытка повторится.
          lastGrowAt = now;
        }
        const info = yield* docker.inspect(job.name).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Inspecting the EGS installer failed", {
              jobId: job.jobId,
              error: error.message,
            }).pipe(Effect.as(undefined)),
          ),
        );
        if (info === undefined)
          return yield* new Abort({ reason: installReasons.containerGone });
        if (!info.running) {
          // Маркер `CG-EGS-DONE`/`CG-EGS-LOGIN-FAILED` скрипт печатает перед выходом:
          // он мог появиться между последним чтением и `inspect`, дочитываем лог.
          yield* readChunk();
          const exitCode = yield* docker
            .wait(job.name)
            .pipe(
              Effect.catchTag("DockerError", (error) =>
                Effect.logWarning(
                  "Waiting for the EGS installer exit code failed",
                  { jobId: job.jobId, error: error.message },
                ).pipe(Effect.as(undefined)),
              ),
            );
          if (exitCode === 3)
            return yield* new Abort({ reason: epicInstallLoginReason });
          if (exitCode === 0 && doneResult !== undefined) return doneResult;
          return yield* new Abort({ reason: installReasons.egsFailed });
        }
        yield* Effect.sleep(INSTALL_POLL);
      }
    });

  /** Только для `install`: у `update` отдельного каталога нет. Сбой — только лог. */
  const removeEgsScratch = (jobId: string) =>
    Effect.tryPromise({
      try: () =>
        rmAsync(egsScratchDir(config, jobId), {
          recursive: true,
          force: true,
        }),
      catch: (cause) => cause,
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Removing the EGS install scratch dir failed", {
          jobId,
          error: String(cause),
        }),
      ),
    );

  /**
   * `install`: `app.json` пишется в каталог scratch до переноса, чтобы один `rename`
   * унёс игру вместе с метаданными — крах не оставит игру без `app.json`. Прежний
   * каталог той же игры уходит в корзину. Scratch убирает агент, не root: overlay
   * нет, каталог и так uid 1000. `update`: установщик писал прямо в `egsGameDir`,
   * `app.json` переписывается через временный файл и `rename`.
   */
  const finishEgs = (
    job: EgsJob,
    result: { readonly version: string; readonly sizeBytes: number },
  ) =>
    Effect.gen(function* () {
      yield* enterFinishing(job);
      yield* stopAndRemove(job.name);
      const promoteFailed = abortWith(installReasons.promote);
      const target = egsGameDir(config, job.appName);
      const stamp = String(yield* Clock.currentTimeMillis);
      const appRecord = JSON.stringify({
        appId: job.appId,
        appName: job.appName,
        version: result.version,
      });
      if (!job.update) {
        // Legendary пишет игру в `/install/<appName>`: сам `egsScratchDir` — каталог
        // бинда, а не каталог игры.
        const from = join(egsScratchDir(config, job.jobId), job.appName);
        yield* Effect.try({
          try: () => {
            const appFile = join(from, EGS_APP_FILE);
            mkdirSync(dirname(appFile), { recursive: true });
            writeFileSync(appFile, appRecord);
            mkdirSync(egsGamesDir(config), { recursive: true });
            if (existsSync(target)) {
              const trash = join(config.libraryDir, TRASH_DIR);
              mkdirSync(trash, { recursive: true });
              renameSync(target, join(trash, `${job.appName}-${stamp}`));
            }
            renameSync(from, target);
          },
          catch: promoteFailed,
        });
        yield* clearTrash.pipe(
          Effect.catchTag("GameRemovalError", (error) =>
            Effect.logWarning("Emptying the library trash failed", {
              jobId: job.jobId,
              appId: job.appId,
              error: error.message,
            }),
          ),
          Effect.catchDefect((defect) =>
            Effect.logWarning("Emptying the library trash failed", {
              jobId: job.jobId,
              appId: job.appId,
              defect: String(defect),
            }),
          ),
        );
      } else {
        yield* Effect.try({
          try: () => {
            const appFile = join(target, EGS_APP_FILE);
            const tmpFile = `${appFile}.tmp-${stamp}`;
            mkdirSync(dirname(appFile), { recursive: true });
            writeFileSync(tmpFile, appRecord);
            renameSync(tmpFile, appFile);
          },
          catch: promoteFailed,
        });
      }
      let published: SharedResult | undefined;
      if (job.shared !== undefined) {
        // В хранилище шаблон уходит вместе с игрой: собрать его до копирования.
        yield* ensureTemplate(job.appId);
        published = yield* deps.sharedPublish.publish(
          job,
          egsSharedPlan({
            config,
            appId: job.appId,
            appName: job.appName,
            gameDir: target,
            buildId: result.version || job.jobId,
            protonBuild: EGS_PROTON_BUILD,
            local: planEgsRemoval(
              join(config.libraryDir, "steamapps"),
              job.appId,
              target,
            ),
          }),
        );
      }
      yield* Effect.logInfo("EGS install finished", {
        jobId: job.jobId,
        appId: job.appId,
        appName: job.appName,
        sizeBytes: result.sizeBytes,
        buildId: result.version,
        shared: published?.shared.path,
      });
      release(job);
      yield* emit(
        published === undefined
          ? {
              _tag: "InstallFinished",
              jobId: job.jobId,
              sizeBytes: result.sizeBytes,
              buildId: result.version,
            }
          : {
              _tag: "InstallFinished",
              jobId: job.jobId,
              sizeBytes: published.sizeBytes,
              buildId: result.version || job.jobId,
              shared: published.shared,
            },
      );
      if (published === undefined) yield* ensureTemplate(job.appId);
      if (!job.update) yield* removeEgsScratch(job.jobId);
    });

  /** Сбой/отмена установки EGS: контейнер убрать (библиотеку не трогаем), `InstallFailed`. */
  const failEgs = (job: EgsJob, abort: Abort) =>
    Effect.gen(function* () {
      yield* Effect.logError("EGS install failed", {
        jobId: job.jobId,
        appId: job.appId,
        appName: job.appName,
        reason: abort.reason,
        cause: abort.cause,
      });
      const removed = yield* removeContainer(
        job,
        "Removing the EGS installer container failed",
      );
      // Контейнер не удалён — бинд ещё смонтирован: каталог уберёт reconcile при
      // следующем старте. У `update` бинд — сама игра.
      if (removed && !job.update) yield* removeEgsScratch(job.jobId);
      release(job);
      yield* failed(job.jobId, abort.reason);
    });

  const start = (command: InstallGame, egs: EgsInstall) =>
    Effect.gen(function* () {
      if (!isValidId(egs.appName)) {
        yield* Effect.logError("Rejected invalid EGS InstallGame", {
          jobId: command.jobId,
          appName: egs.appName,
        });
        return yield* failed(command.jobId, installReasons.invalidCommand);
      }
      // Без установленной игры бинд `egsGameDir` создал бы Docker (от root, пустым),
      // и установщик ничего бы не обновил.
      if (egs.update && !existsSync(egsGameDir(config, egs.appName))) {
        yield* Effect.logError("Rejected EGS update for a missing game", {
          jobId: command.jobId,
          appName: egs.appName,
        });
        return yield* failed(command.jobId, installReasons.egsGameMissing);
      }
      // EGS не использует SCRATCH_DIR клиента (нет overlay) — только ФС библиотеки.
      const scratchRoot = Option.getOrElse(config.installScratchDir, () => "");
      const enoughSpace = yield* makeRoom(freeSpace, scratchRoot).pipe(
        Effect.provideService(AgentConfig, config),
        Effect.provideService(DockerClient, docker),
      );
      if (!enoughSpace)
        return yield* failed(command.jobId, installReasons.noSpace);
      const job: EgsJob = {
        jobId: command.jobId,
        appId: command.appId,
        appName: egs.appName,
        exchangeCode: egs.exchangeCode,
        update: egs.update,
        shared: command.shared,
        name: egsInstallContainerName(command.jobId),
        cancelRequested: yield* Deferred.make<void>(),
        phase: "downloading",
        publishGrant: undefined,
      };
      state.current = job;
      yield* Effect.logInfo("InstallGame (EGS) accepted", {
        jobId: job.jobId,
        appId: job.appId,
        appName: job.appName,
        update: job.update,
      });
      yield* Effect.forkIn(
        runLifecycle(job, {
          download: downloadEgs,
          finish: finishEgs,
          fail: failEgs,
        }),
        scope,
      );
    });

  return { start };
};
