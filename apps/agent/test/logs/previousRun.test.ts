// Хвост прошлого запуска агента (Task 7, спека 2026-12-07 «Логи в админке»
// §«Хвост прошлого запуска»): агент работает в контейнере `cg-agent` без
// `RestartPolicy` (compose/systemd его перезапускает); при падении (Bun OOM и
// т. п.) вывод прошлого запуска остаётся в журнале Docker того же контейнера.
// `shipPreviousRun` при старте один раз отдаёт его конец в `LogSink`, чтобы
// было видно причину падения.
import { describe, expect, it } from "bun:test";
import { Effect, Stream } from "effect";
import {
  DockerClient,
  type DockerClientShape,
  type DockerLogLine,
} from "../../src/DockerClient";
import { LogSink } from "../../src/logs/LogSink";
import {
  AGENT_CONTAINER_NAME,
  PREVIOUS_RUN_LINES,
  shipPreviousRun,
} from "../../src/logs/previousRun";
import { unusedDocker } from "../fakes";

/** Метка времени Docker (RFC3339Nano) — `i`-я секунда от полуночи 2026-12-08. */
const dockerTs = (i: number): string =>
  `2026-12-08T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(
    i % 60,
  ).padStart(2, "0")}.000000000Z`;

describe("shipPreviousRun", () => {
  it("ships only lines before agent start, at most 200", async () => {
    // startedAt = 00:10:00 — между l299 (00:04:59) и after0 (00:15:00).
    const startedAt = new Date("2026-12-08T00:10:00.000Z");
    const before: ReadonlyArray<DockerLogLine> = Array.from(
      { length: 300 },
      (_, i) => ({ stream: "stdout" as const, at: dockerTs(i), text: `l${i}` }),
    );
    const after: ReadonlyArray<DockerLogLine> = Array.from(
      { length: 5 },
      (_, i) => ({
        stream: "stdout" as const,
        at: dockerTs(900 + i),
        text: `after${i}`,
      }),
    );
    const docker: DockerClientShape = {
      ...unusedDocker,
      logLines: (name, opts) => {
        expect(name).toBe(AGENT_CONTAINER_NAME);
        expect(opts).toEqual({ follow: false, tail: 400 });
        return Stream.fromIterable([...before, ...after]);
      },
    };
    const sink = LogSink.make();

    await Effect.runPromise(
      shipPreviousRun(startedAt).pipe(
        Effect.provideService(DockerClient, docker),
        Effect.provideService(LogSink, sink),
      ),
    );

    const lines = sink.take(1000);
    expect(lines.length).toBe(PREVIOUS_RUN_LINES);
    expect(lines.every((l) => l.source === "agent")).toBe(true);
    expect(lines.every((l) => l.stream === "previous-run")).toBe(true);
    expect(lines.every((l) => l.level === "Info")).toBe(true);
    // Последние 200 из 300 строк «до»: l100..l299, по возрастанию времени.
    expect(lines[0]?.message).toBe("l100");
    expect(lines.at(-1)?.message).toBe("l299");
    expect(lines[0]?.at).toBe(dockerTs(100));
  });

  it("fatal Bun output on stderr is kept as a line", async () => {
    const startedAt = new Date("2026-12-08T00:10:00.000Z");
    const docker: DockerClientShape = {
      ...unusedDocker,
      logLines: () =>
        Stream.fromIterable([
          {
            stream: "stderr" as const,
            at: dockerTs(0),
            text: "error: Out of memory",
          },
        ]),
    };
    const sink = LogSink.make();

    await Effect.runPromise(
      shipPreviousRun(startedAt).pipe(
        Effect.provideService(DockerClient, docker),
        Effect.provideService(LogSink, sink),
      ),
    );

    const lines = sink.take(10);
    expect(lines.some((l) => l.message === "error: Out of memory")).toBe(true);
  });

  it("missing container ships nothing and does not fail", async () => {
    // `unusedDocker.logLines` отдаёт `Stream.empty` — как и реальный клиент
    // на 404 (нет контейнера, агент запущен не из compose).
    const sink = LogSink.make();

    await Effect.runPromise(
      shipPreviousRun(new Date()).pipe(
        Effect.provideService(DockerClient, unusedDocker),
        Effect.provideService(LogSink, sink),
      ),
    );

    expect(sink.take(10)).toEqual([]);
  });
});
