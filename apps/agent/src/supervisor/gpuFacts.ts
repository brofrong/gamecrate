// Ответ пробы GPU образа (`selkies-gpu-probe`) у воркера один и тот же, а проба держит старт
// стола 2 с: агент помнит ответ первой сессии и передаёт его следующим.
import { Effect } from "effect";
import type { DockerClientShape } from "../DockerClient";
import { GPU_FACTS_FILE, GPU_FACTS_POLL, GPU_FACTS_TIMEOUT } from "./constants";

const FACT = /^SELKIES_GPU_[A-Z0-9_]{1,40}=[A-Za-z0-9_./:-]{0,120}$/;
const REQUIRED = ["SELKIES_GPU_PRESENT=true", "SELKIES_GPU_ACCELERATED=true"];
const MAX_FACTS = 32;

/** Ответ уходит в env следующих контейнеров: только известный формат; иначе `undefined`. */
export const parseGpuFacts = (stdout: string): string | undefined => {
  const lines = stdout.trimEnd().split("\n");
  return lines.length <= MAX_FACTS &&
    lines.every((line) => FACT.test(line)) &&
    REQUIRED.every((line) => lines.includes(line))
    ? lines.join("\n")
    : undefined;
};

export interface GpuFacts {
  /** Для `CG_GPU_FACTS`; `undefined` — ещё не известен. */
  readonly known: () => string | undefined;
  /**
   * Только до открытия ворот дома: код игрока ещё не запускался и файл не подменит.
   * Не вышло — больше не пробует: образ без обёртки пробы файла не оставит никогда.
   */
  readonly learn: (container: string) => Effect.Effect<void>;
  readonly forget: () => void;
}

export const makeGpuFacts = (docker: DockerClientShape): GpuFacts => {
  let facts: string | undefined;
  let tried = false;
  return {
    known: () => facts,
    learn: (container) =>
      Effect.suspend(() => {
        if (tried) return Effect.void;
        tried = true;
        return Effect.gen(function* () {
          while (true) {
            const { exitCode, stdout } = yield* docker.exec(container, [
              "cat",
              GPU_FACTS_FILE,
            ]);
            // Пустой — проба ещё пишет.
            if (exitCode === 0 && stdout.trim() !== "") {
              facts = parseGpuFacts(stdout);
              if (facts === undefined)
                yield* Effect.logWarning("GPU facts have an unknown format", {
                  container,
                });
              return;
            }
            yield* Effect.sleep(GPU_FACTS_POLL);
          }
        }).pipe(
          Effect.timeoutOrElse({
            duration: GPU_FACTS_TIMEOUT,
            orElse: () =>
              Effect.logWarning("GPU facts did not appear", { container }),
          }),
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Reading GPU facts failed", {
              container,
              error: error.message,
            }),
          ),
        );
      }),
    forget: () => {
      facts = undefined;
      tried = false;
    },
  };
};
