import type { GameFrames } from "@cg/rpc";
import { Clock, Duration, Effect } from "effect";
import { commands } from "./commands";
import { GAME_FPS_PERIOD, GAME_FPS_TIMEOUT } from "./constants";
import type { SupervisorBase } from "./deps";
import type { GameMetrics, Session } from "./session";

const MAX_FPS = 10_000;

/** Вывод `cg-game-fps`; пусто — игра не показала ни кадра. */
export const parseGameFrames = (stdout: string): GameFrames | undefined => {
  const match = /^(\d+(?:\.\d+)?)\t(\d{1,6})$/.exec(stdout.trim());
  if (match === null) return undefined;
  const fps = Number(match[1]);
  return fps > MAX_FPS ? undefined : { fps, maxGapMs: Number(match[2]) };
};

/** Коды shell «не исполняется» и «не найдено»: образ собран без `cg-game-fps`. */
const isMissing = (exitCode: number) => exitCode === 126 || exitCode === 127;

export const makeGameFrames = ({
  docker,
  emit,
}: Pick<SupervisorBase, "docker" | "emit">) => {
  /** До конца игры (`session.metrics` сменился). Сбой — предупреждение только при первом подряд. */
  const watchFrames = (session: Session, metrics: GameMetrics) =>
    Effect.gen(function* () {
      const period = Duration.toMillis(GAME_FPS_PERIOD);
      let failing = false;
      while (session.metrics === metrics) {
        const startedAt = yield* Clock.currentTimeMillis;
        const result = yield* docker
          .exec(session.name, commands.gameFps, { timeout: GAME_FPS_TIMEOUT })
          .pipe(
            Effect.catchTag("DockerError", (error) =>
              Effect.succeed({ exitCode: -1, stdout: error.message }),
            ),
          );
        if (session.metrics !== metrics || isMissing(result.exitCode)) return;
        const failed = result.exitCode !== 0;
        if (failed && !failing)
          yield* Effect.logWarning("Game frames check failed", {
            sessionId: session.sessionId,
            exitCode: result.exitCode,
          });
        failing = failed;
        const frames = failed ? undefined : parseGameFrames(result.stdout);
        if (frames !== undefined)
          yield* emit({
            _tag: "GameFrames",
            sessionId: session.sessionId,
            ...frames,
          });
        const spent = (yield* Clock.currentTimeMillis) - startedAt;
        yield* Effect.sleep(Duration.millis(Math.max(0, period - spent)));
      }
    });

  return { watchFrames };
};

export type GameFramesWatcher = ReturnType<typeof makeGameFrames>;
