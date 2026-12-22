import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentReport } from "@cg/rpc";
import { Deferred, Effect } from "effect";
import type { AgentConfig, AgentConfigValues } from "../config";
import type { DockerClient, DockerClientShape } from "../DockerClient";
import { cleanup, type Overlays } from "../Overlay";
import {
  type PrefixTemplatesShape,
  TEMPLATE_INSTALL_WAIT,
} from "../PrefixTemplate";
import { TEMPLATE_MARKER, templateDir } from "../prefixCache";
import type { ProfileCommitter } from "../profile/ProfileCommitter";
import type { ProfileStore } from "../profile/ProfileStore";
import { STOP_TIMEOUT_SEC } from "../supervisor/constants";
import {
  Abort,
  type InstallJob,
  type InstallState,
  installReasons,
} from "./common";

export type Services =
  AgentConfig | DockerClient | ProfileStore | ProfileCommitter;

/** Подставляет сервисы, взятые при сборке установщика. */
export type WithServices = <A, E>(
  effect: Effect.Effect<A, E, Services>,
) => Effect.Effect<A, E>;

export interface PipelineDeps {
  readonly config: AgentConfigValues;
  readonly docker: DockerClientShape;
  readonly templates: PrefixTemplatesShape;
  readonly withServices: WithServices;
  readonly state: InstallState;
  readonly emit: (report: AgentReport) => Effect.Effect<void>;
}

export const abortWith = (reason: string) => (cause: unknown) =>
  new Abort({ reason, cause });

export const makePipeline = (deps: PipelineDeps) => {
  const { config, docker, templates, withServices, state, emit } = deps;

  /** Слот установщика свободен, если его ещё держит эта задача. */
  const release = (job: InstallJob) => {
    if (state.current === job) state.current = undefined;
  };

  /** Слои убрать; не вышло — только лог (при старте агента уберутся). */
  const cleanupLogged = (overlays: Overlays) =>
    cleanup(overlays).pipe(
      withServices,
      Effect.catchTag("OverlayError", (error) =>
        Effect.logWarning("Removing install layers failed", {
          jobId: overlays.id,
          operation: error.operation,
          error: error.message,
        }),
      ),
    );

  /** Игра скачана: отмена больше не принимается, этап `moving`. */
  const enterFinishing = (job: InstallJob) =>
    Effect.gen(function* () {
      job.phase = "finishing";
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "moving" });
    });

  const stopAndRemove = (name: string) =>
    docker
      .stop(name, STOP_TIMEOUT_SEC)
      .pipe(
        Effect.andThen(docker.remove(name)),
        Effect.mapError(abortWith(installReasons.stop)),
      );

  /** Удалить контейнер при сбое: `false` — не вышло (только лог `message`). */
  const removeContainer = (job: InstallJob, message: string) =>
    docker.remove(job.name).pipe(
      Effect.as(true),
      Effect.catchTag("DockerError", (error) =>
        Effect.logError(message, {
          jobId: job.jobId,
          error: error.message,
        }).pipe(Effect.as(false)),
      ),
    );

  /**
   * Шаблон префикса Proton: ждём не дольше `TEMPLATE_INSTALL_WAIT`, дальше он собирается в фоне.
   * Устаревший не ждём: сессия работает и с ним, а пересоберёт его `refreshTemplates`.
   */
  const ensureTemplate = (appId: number) =>
    existsSync(join(templateDir(config, appId), TEMPLATE_MARKER))
      ? Effect.succeed("present" as const)
      : templates.ensure(appId).pipe(
          Effect.timeoutOrElse({
            duration: TEMPLATE_INSTALL_WAIT,
            orElse: () => Effect.succeed("pending" as const),
          }),
        );

  /**
   * Загрузка наперегонки с `CancelInstall`, затем завершение. Любой `Abort`
   * и дефект (ошибка в коде) — сбой задачи: `fail` убирает контейнер,
   * оркестратору — `InstallFailed`, слот установщика свободен.
   */
  const runLifecycle = <J extends InstallJob, A>(
    job: J,
    steps: {
      readonly download: (job: J) => Effect.Effect<A, Abort>;
      readonly finish: (job: J, result: A) => Effect.Effect<void, Abort>;
      readonly fail: (job: J, abort: Abort) => Effect.Effect<void>;
    },
  ) =>
    Effect.gen(function* () {
      const outcome = yield* Effect.raceFirst(
        steps
          .download(job)
          .pipe(
            Effect.map((result) => ({ cancelled: false as const, result })),
          ),
        Deferred.await(job.cancelRequested).pipe(
          Effect.as({ cancelled: true as const }),
        ),
      );
      if (outcome.cancelled)
        return yield* new Abort({ reason: installReasons.cancelled });
      yield* steps.finish(job, outcome.result);
    }).pipe(
      Effect.catchTag("InstallAbort", (abort) => steps.fail(job, abort)),
      Effect.catchDefect((defect) =>
        steps.fail(
          job,
          new Abort({ reason: installReasons.unexpected, cause: defect }),
        ),
      ),
      Effect.ensuring(Effect.sync(() => release(job))),
    );

  return {
    release,
    cleanupLogged,
    enterFinishing,
    stopAndRemove,
    removeContainer,
    ensureTemplate,
    runLifecycle,
  };
};

export type Pipeline = ReturnType<typeof makePipeline>;
