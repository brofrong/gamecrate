import { Effect } from "effect";
import { isGone } from "../DockerClient";
import { commands, gameCommands } from "./commands";
import {
  CLOUD_DONE,
  failReasons,
  GAME_EXIT_POLL,
  GAME_EXIT_TIMEOUT,
  GPU_CHANGED_LINE,
  GPU_FAILURE_LINE,
  GPU_VERIFIED_LINE,
  READY_POLL,
  READY_TIMEOUT,
} from "./constants";
import type { SupervisorBase } from "./deps";
import type { GpuFacts } from "./gpuFacts";
import {
  Abort,
  CheckFailed,
  type CloudBaseline,
  type CloudEvents,
  type Session,
  type Target,
} from "./session";

export const makeChecks = ({
  docker,
  gpuFacts,
}: Pick<SupervisorBase, "docker"> & { readonly gpuFacts: GpuFacts }) => {
  const exec = (target: Target, cmd: ReadonlyArray<string>) =>
    docker.exec(target.name, cmd);

  /** Exec, для которого «контейнера нет» — конец сессии. */
  const execAlive = (target: Target, cmd: ReadonlyArray<string>) =>
    exec(target, cmd).pipe(
      Effect.catchIf(isGone, (cause) =>
        Effect.fail(new Abort({ reason: failReasons.containerGone, cause })),
      ),
    );

  /** grep: 0 — есть строки, 1 — нет; другое — ошибка (нет файла и т.п.). */
  const cloudEvents = (target: Target): Effect.Effect<CloudEvents> =>
    exec(target, commands.cloud(target.appId)).pipe(
      Effect.map(({ exitCode, stdout }): CloudEvents =>
        exitCode === 0 || exitCode === 1
          ? stdout
              .split("\n")
              .filter((line) => line !== "")
              .map((line) =>
                line.includes("Starting sync")
                  ? "started"
                  : CLOUD_DONE.some((done) => line.includes(done))
                    ? "done"
                    : "failed",
              )
          : "unknown",
      ),
      Effect.orElseSucceed((): CloudEvents => "unknown"),
    );

  const countCloudEvents = (target: Target): Effect.Effect<CloudBaseline> =>
    Effect.map(cloudEvents(target), (events) =>
      events === "unknown" ? events : events.length,
    );

  /** pgrep: 0 — игра идёт, 1 — нет; любой другой код — проверка не удалась. */
  const gameAlive = (target: Target) =>
    execAlive(target, gameCommands(target).game).pipe(
      Effect.flatMap(({ exitCode }) =>
        exitCode === 0
          ? Effect.succeed(true)
          : exitCode === 1
            ? Effect.succeed(false)
            : Effect.fail(
                new CheckFailed({ message: `pgrep exited with ${exitCode}` }),
              ),
      ),
    );

  /** Уход обёртки `cg-game-exit` значит, что игра вышла и конец записан. */
  const awaitGameExit = (session: Session) =>
    Effect.gen(function* () {
      while (
        yield* gameAlive(session).pipe(
          Effect.catchTag("Abort", () => Effect.succeed(false)),
          Effect.catchTag(["DockerError", "CheckFailed"], () =>
            Effect.succeed(true),
          ),
        )
      )
        yield* Effect.sleep(GAME_EXIT_POLL);
    }).pipe(
      Effect.timeoutOrElse({
        duration: GAME_EXIT_TIMEOUT,
        orElse: () =>
          Effect.logWarning(
            "Game did not exit after SIGTERM, saving the profile anyway",
            { sessionId: session.sessionId },
          ),
      }),
    );

  /** Ждёт ответа Selkies; строка про GPU в логе или таймаут — `Abort`. */
  const waitReady = (session: Session) =>
    Effect.gen(function* () {
      // Selkies в secure mode без главного ключа отвечает на /api/status отказом.
      const probeCommand =
        session.masterToken !== undefined
          ? commands.probeWithKey
          : commands.probe;
      while (true) {
        const ready = yield* execAlive(session, probeCommand).pipe(
          Effect.map(({ exitCode }) => exitCode === 0),
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Selkies probe failed", {
              sessionId: session.sessionId,
              error: error.message,
            }).pipe(Effect.as(false)),
          ),
        );
        // Строка entrypoint'а печатается до старта Selkies — к моменту ответа
        // она уже в логе.
        const logs = yield* docker
          .logs(session.name)
          .pipe(Effect.orElseSucceed(() => ""));
        if (logs.includes(GPU_FAILURE_LINE)) {
          gpuFacts.forget();
          return yield* new Abort({ reason: failReasons.gpuCapture });
        }
        if (ready) {
          // С готовым ответом пробы настоящая ещё идёт в фоне: стрим без GPU не отдаём.
          if (!session.gpuFactsGiven || logs.includes(GPU_VERIFIED_LINE))
            return;
          if (logs.includes(GPU_CHANGED_LINE)) {
            gpuFacts.forget();
            return yield* Effect.logWarning(
              "GPU facts changed, the next session will probe again",
              { sessionId: session.sessionId },
            );
          }
        }
        yield* Effect.sleep(READY_POLL);
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: READY_TIMEOUT,
        orElse: () =>
          Effect.fail(new Abort({ reason: failReasons.streamTimeout })),
      }),
    );

  return {
    exec,
    execAlive,
    cloudEvents,
    countCloudEvents,
    gameAlive,
    awaitGameExit,
    waitReady,
  };
};

export type Checks = ReturnType<typeof makeChecks>;
