// После падения агента (например, Bun OOM) новый процесс работает в том же
// контейнере `cg-agent`, и вывод прошлого запуска остаётся в его журнале Docker:
// отправляем его конец, чтобы было видно, почему агент умер. Нет контейнера (не
// из compose) или любая ошибка Docker — тихо ничего, старт не задерживается.
import { Effect, Stream } from "effect";
import { compareDockerTs, DockerClient } from "../DockerClient";
import { LogSink } from "./LogSink";

/** Имя контейнера агента — `container_name` в `deploy/compose.worker.yaml`. */
export const AGENT_CONTAINER_NAME = "cg-agent";

export const PREVIOUS_RUN_LINES = 200;

/** `tail` у `GET …/logs` применяется до отбора по времени: часть строк окажется текущим запуском. */
const FETCH_TAIL_LINES = PREVIOUS_RUN_LINES * 2;

/**
 * `startedAt` с точностью до мс, метки Docker — RFC3339Nano (нс): `compareDockerTs`
 * приводит обе к (секунды, наносекунды), разная точность не искажает порядок.
 */
export const shipPreviousRun = (
  startedAt: Date,
): Effect.Effect<void, never, DockerClient | LogSink> =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const sink = yield* LogSink;
    const startedAtIso = startedAt.toISOString();

    const before = yield* docker
      .logLines(AGENT_CONTAINER_NAME, { follow: false, tail: FETCH_TAIL_LINES })
      .pipe(
        Stream.filter((line) => compareDockerTs(line.at, startedAtIso) < 0),
        Stream.runCollect,
      );

    for (const line of Array.from(before).slice(-PREVIOUS_RUN_LINES)) {
      sink.push({
        at: line.at,
        source: "agent",
        stream: "previous-run",
        level: "Info",
        message: line.text,
      });
    }
  }).pipe(Effect.catchCause(() => Effect.void));
