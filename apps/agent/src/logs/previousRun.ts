// Хвост прошлого запуска агента (Task 7, спека 2026-12-07 «Логи в админке»
// §«Хвост прошлого запуска»). Агент работает в контейнере `cg-agent`
// (`container_name` в `deploy/compose.worker.yaml`) без `RestartPolicy` —
// при падении (например, Bun OOM) его перезапускает снаружи (compose/systemd
// и т. п.), а вывод прошлого запуска остаётся в журнале того же контейнера
// Docker (новый процесс — тот же контейнер). `shipPreviousRun` при старте
// один раз вычитывает конец этого журнала со временем раньше запуска текущего
// процесса и отдаёт его в `LogSink`, чтобы в центральных логах было видно,
// почему агент умер. Лучше-чем-ничего: нет контейнера (агент запущен не из
// compose — 404 у `DockerClient.logLines`) или любая ошибка Docker — тихо
// ничего, не роняет и не задерживает старт.
import { Effect, Stream } from "effect";
import { compareDockerTs, DockerClient } from "../DockerClient";
import { LogSink } from "./LogSink";

/** Имя контейнера агента — `container_name` в `deploy/compose.worker.yaml`. */
export const AGENT_CONTAINER_NAME = "cg-agent";

/** Сколько последних строк прошлого запуска отправить. */
export const PREVIOUS_RUN_LINES = 200;

/**
 * Сколько строк запросить у Docker: `tail` у `GET …/logs` применяется ДО
 * отбора по времени, поэтому значения просто `PREVIOUS_RUN_LINES` может не
 * хватить — часть «последних N строк контейнера» окажется уже текущим
 * запуском и будет отфильтрована. Берём с запасом (вдвое).
 */
const FETCH_TAIL_LINES = PREVIOUS_RUN_LINES * 2;

/**
 * Хвост прошлого запуска агента: последние `PREVIOUS_RUN_LINES` строк
 * журнала контейнера `cg-agent` со временем раньше `startedAt` — одним
 * пакетом в `LogSink` (`source: "agent"`, `stream: "previous-run"`,
 * `level: "Info"`, `at` — время Docker, не момент отправки). `startedAt` —
 * `Date` (точность мс), метки Docker — RFC3339Nano (точность нс);
 * сравниваются через `compareDockerTs` по `startedAt.toISOString()` — он сам
 * приводит обе строки к (секунды, наносекунды), так что разная точность не
 * искажает порядок.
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
