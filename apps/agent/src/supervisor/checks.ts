// Проверки внутри контейнера сессии: exec, игра, облако, готовность Selkies.
import { Effect } from "effect";
import { isGone } from "../DockerClient";
import { commands, gameCommands } from "./commands";
import {
  failReasons,
  GAME_EXIT_POLL,
  GAME_EXIT_TIMEOUT,
  GPU_FAILURE_LINE,
  READY_POLL,
  READY_TIMEOUT,
} from "./constants";
import type { SupervisorBase } from "./deps";
import {
  Abort,
  CheckFailed,
  type CloudCount,
  type Session,
  type Target,
} from "./session";

export const makeChecks = ({ docker }: Pick<SupervisorBase, "docker">) => {
  const exec = (target: Target, cmd: ReadonlyArray<string>) =>
    docker.exec(target.name, cmd);

  /** Exec, для которого «контейнера нет» — конец сессии. */
  const execAlive = (target: Target, cmd: ReadonlyArray<string>) =>
    exec(target, cmd).pipe(
      Effect.catchIf(isGone, (cause) =>
        Effect.fail(new Abort({ reason: failReasons.containerGone, cause })),
      ),
    );

  /** grep -c: 0 — есть совпадения, 1 — нет (stdout «0»); другое — ошибка (нет файла и т.п.). */
  const cloudCount = (target: Target): Effect.Effect<CloudCount> =>
    exec(target, commands.cloud).pipe(
      Effect.map(({ exitCode, stdout }): CloudCount => {
        const count = Number(stdout.trim());
        return (exitCode === 0 || exitCode === 1) &&
          stdout.trim() !== "" &&
          Number.isInteger(count) &&
          count >= 0
          ? count
          : "unknown";
      }),
      Effect.orElseSucceed((): CloudCount => "unknown"),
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

  /**
   * Своя игра после SIGTERM, EGS-игра после `cg-egs-close` (`wineserver -k`):
   * ждёт, пока обёртка `cg-game-exit` уйдёт (игра вышла и конец записан), не
   * дольше `GAME_EXIT_TIMEOUT` — иначе предупреждение. Контейнера нет — ждать
   * нечего; сбой проверки — опрос продолжается.
   */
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
      // Защищённая сессия: проба шлёт главный ключ (`$SELKIES_MASTER_TOKEN`
      // из окружения контейнера, не литерал аргумента `docker exec`) — иначе
      // Selkies в secure mode ответит на /api/status отказом.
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
        if (logs.includes(GPU_FAILURE_LINE))
          return yield* new Abort({ reason: failReasons.gpuCapture });
        if (ready) return;
        yield* Effect.sleep(READY_POLL);
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: READY_TIMEOUT,
        orElse: () =>
          Effect.fail(new Abort({ reason: failReasons.streamTimeout })),
      }),
    );

  return { exec, execAlive, cloudCount, gameAlive, awaitGameExit, waitReady };
};

export type Checks = ReturnType<typeof makeChecks>;
