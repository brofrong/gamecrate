// Хвосты файлов Steam и вывода контейнеров (Task 6, спека 2026-12-07 «Логи в
// админке» §«Хвосты файлов Steam и вывода контейнеров»). Опрос файлов и
// `finish` рассчитаны так, что тестам не нужно ждать реальную секунду
// `TAIL_POLL`: первый опрос файлов идёт сразу при форке (ловит исходное
// состояние), а `finish` сам делает последний проход по файлам и контейнеру —
// этого достаточно, чтобы проверить «новые строки между опросами» без
// `TestClock` и без сна на целый `TAIL_POLL`.
import { describe, expect, it } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { droppedMessage } from "@cg/rpc";
import { Cause, Duration, Effect, Exit, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import {
  DockerClient,
  type DockerClientShape,
  DockerError,
  type DockerLogLine,
} from "../../src/DockerClient";
import { LogSink, type LogSinkShape } from "../../src/logs/LogSink";
import {
  initialOffset,
  readNew,
  recoverFromSetupFailure,
  startTails,
  TAIL_FINISH_TIMEOUT,
  TAIL_RECONNECT,
} from "../../src/logs/tails";
import type { Overlays } from "../../src/Overlay";
import { unusedDocker } from "../fakes";

/** Overlays-фикстура: только `client.lower`/`client.upper` используются хвостами. */
const makeOverlays = (root: string): Overlays => ({
  id: "t1",
  prefix: "cg-s",
  labels: {},
  scratch: [],
  client: {
    volume: "v-client",
    lower: join(root, "lower"),
    upper: join(root, "upper"),
    work: join(root, "work"),
    volatile: true,
    metacopy: true,
  },
  apps: {
    volume: "v-apps",
    lower: join(root, "apps-lower"),
    upper: join(root, "apps-upper"),
    work: join(root, "apps-work"),
    volatile: true,
    metacopy: true,
  },
});

/** Готовит временный каталог с overlays и пустым `upper/logs`. */
const prepOverlays = () => {
  const root = mkdtempSync(join(tmpdir(), "cg-tails-"));
  const overlays = makeOverlays(root);
  mkdirSync(join(overlays.client.upper, "logs"), { recursive: true });
  return { root, overlays };
};

/** Путь файла журнала в слое (как приватный `logPath` в `tails.ts`). */
const filePathIn = (layerDir: string, file: string) =>
  join(layerDir, "logs", `${file}.txt`);

describe("readNew", () => {
  it("returns whole lines and keeps the partial tail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-tails-"));
    try {
      const path = join(dir, "content_log.txt");
      writeFileSync(path, "line one\nline two\nline three (no newl");
      const first = await Effect.runPromise(
        readNew(path, { offset: 0, partial: "" }),
      );
      expect(first.lines).toEqual(["line one", "line two"]);
      expect(first.state.partial).toBe("line three (no newl");

      appendFileSync(path, "ine)\nline four\n");
      const second = await Effect.runPromise(readNew(path, first.state));
      expect(second.lines).toEqual(["line three (no newline)", "line four"]);
      expect(second.state.partial).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("holds back an incomplete trailing UTF-8 byte sequence until the next read completes it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-tails-"));
    try {
      const path = join(dir, "content_log.txt");
      const cyr = Buffer.from("привет", "utf8");
      // Файл кончается на первый байт многобайтового символа «п» (0xD0 0xBF).
      writeFileSync(
        path,
        Buffer.concat([Buffer.from("line1\n"), cyr.subarray(0, 1)]),
      );
      const first = await Effect.runPromise(
        readNew(path, { offset: 0, partial: "" }),
      );
      expect(first.lines).toEqual(["line1"]);
      // Обрезанный байт не должен быть декодирован как есть (U+FFFD и т. п.).
      expect(first.state.partial).toBe("");

      appendFileSync(path, cyr.subarray(1));
      appendFileSync(path, "\n");
      const second = await Effect.runPromise(readNew(path, first.state));
      expect(second.lines).toEqual(["привет"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("restarts from 0 when the file shrank", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-tails-"));
    try {
      const path = join(dir, "content_log.txt");
      writeFileSync(path, "aaaaaaaaaa\n");
      const first = await Effect.runPromise(
        readNew(path, { offset: 0, partial: "" }),
      );
      expect(first.lines).toEqual(["aaaaaaaaaa"]);

      // Steam перезаписал журнал заново — он стал короче прежнего offset.
      writeFileSync(path, "new\n");
      const second = await Effect.runPromise(readNew(path, first.state));
      expect(second.lines).toEqual(["new"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("startTails", () => {
  it("copy-up: lines from the lower template are not re-sent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-tails-"));
    try {
      const lowerPath = join(dir, "lower.txt");
      const upperPath = join(dir, "upper.txt");
      const template = "t1\nt2\nt3\n";
      writeFileSync(lowerPath, template);
      writeFileSync(upperPath, `${template}n1\nn2\n`);

      const offset = await Effect.runPromise(initialOffset(lowerPath));
      expect(offset).toBe(Buffer.byteLength(template));

      const { lines } = await Effect.runPromise(
        readNew(upperPath, { offset, partial: "" }),
      );
      expect(lines).toEqual(["n1", "n2"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finish reads the rest of the file and container output after the last timestamp", async () => {
    const { root, overlays } = prepOverlays();
    try {
      const sink = LogSink.make();
      const t0 = "2026-12-07T10:00:00.000000000Z";
      const t1 = "2026-12-07T10:00:01.000000000Z";
      const t2 = "2026-12-07T10:00:02.000000000Z";
      const docker: DockerClientShape = {
        ...unusedDocker,
        logLines: (_name, opts) => {
          if (opts.follow) {
            const boot: DockerLogLine = {
              stream: "stdout",
              at: t0,
              text: "boot",
            };
            return Stream.concat(Stream.fromIterable([boot]), Stream.never);
          }
          // Старая строка с тем же timestamp, что и последняя отданная
          // follow'ом — должна быть отфильтрована.
          const replayed: ReadonlyArray<DockerLogLine> = [
            { stream: "stdout", at: t0, text: "boot (replay)" },
            { stream: "stdout", at: t1, text: "new1" },
            { stream: "stderr", at: t2, text: "new2" },
          ];
          return Stream.fromIterable(replayed);
        },
      };

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* startTails({
              container: "cg-session-s1",
              overlays,
              files: ["content_log"],
              meta: { sessionId: "s1" },
              fromNow: false,
            });
            // Дать фолловеру доставить "boot" и очистить буфер — дальше
            // интересует только то, что добавит именно `finish`.
            yield* Effect.sleep(Duration.millis(30));
            sink.take(100);

            appendFileSync(
              filePathIn(overlays.client.upper, "content_log"),
              "extra1\nextra2\n",
            );
            yield* handle.finish;
          }),
        ).pipe(
          Effect.provideService(DockerClient, docker),
          Effect.provideService(LogSink, sink),
        ),
      );

      const lines = sink.take(100).map((l) => l.message);
      expect(lines).toEqual(["extra1", "extra2", "new1", "new2"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a broken follow reconnects after the last line without duplicates", async () => {
    const { root, overlays } = prepOverlays();
    try {
      const sink = LogSink.make();
      const t0 = "2026-12-07T10:00:00.500000000Z";
      const t1 = "2026-12-07T10:00:00.900000000Z";
      const follows: Array<number | undefined> = [];
      const boot: DockerLogLine = { stream: "stdout", at: t0, text: "boot" };
      const after: DockerLogLine = { stream: "stdout", at: t1, text: "after" };
      const docker: DockerClientShape = {
        ...unusedDocker,
        logLines: (_name, opts) => {
          if (!opts.follow) return Stream.empty;
          follows.push(opts.since);
          // Первое соединение рвётся после простоя (прод 2026-12-08:
          // «The operation timed out.» после ~5 мин тишины в stdout).
          if (follows.length === 1)
            return Stream.concat(
              Stream.make(boot),
              Stream.fail(
                new DockerError({
                  operation: "logLines",
                  message: "The operation timed out.",
                }),
              ),
            );
          // `since` — целые секунды: Docker отдаёт и уже показанную строку.
          return Stream.concat(
            Stream.make(boot, after),
            Stream.never,
          );
        },
      };

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* startTails({
              container: "cg-session-s1",
              overlays,
              files: [],
              meta: {},
              fromNow: false,
            });
            const settle = Effect.promise(() => Bun.sleep(30));
            yield* settle;
            // До паузы переподключения второго соединения нет.
            expect(follows).toEqual([undefined]);
            yield* TestClock.adjust(TAIL_RECONNECT);
            yield* settle;
            yield* handle.finish;
          }),
        ).pipe(
          Effect.provideService(DockerClient, docker),
          Effect.provideService(LogSink, sink),
          Effect.provide(TestClock.layer()),
        ),
      );

      expect(follows).toEqual([undefined, 1796637600]);
      expect(sink.take(100).map((l) => l.message)).toEqual(["boot", "after"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("container stdout spam respects 200 lines/s", async () => {
    const { root, overlays } = prepOverlays();
    try {
      // Фиксированные часы ограничителя скорости — все 5000 строк попадают в
      // одно и то же окно секунды независимо от реальной скорости теста.
      const sink = LogSink.make([], () => 1_000_000_000);
      const many: ReadonlyArray<DockerLogLine> = Array.from(
        { length: 5000 },
        (_, i) => ({
          stream: "stdout" as const,
          at: `2026-12-07T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000000000Z`,
          text: `l${i}`,
        }),
      );
      const docker: DockerClientShape = {
        ...unusedDocker,
        logLines: (_name, opts) =>
          opts.follow
            ? Stream.concat(Stream.fromIterable(many), Stream.never)
            : Stream.empty,
      };

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* startTails({
              container: "cg-session-s1",
              overlays,
              files: [],
              meta: {},
              fromNow: false,
            });
            yield* Effect.sleep(Duration.millis(80));
            yield* handle.finish;
          }),
        ).pipe(
          Effect.provideService(DockerClient, docker),
          Effect.provideService(LogSink, sink),
        ),
      );

      const lines = sink.take(10_000);
      expect(lines.length).toBe(201);
      expect(lines[200]?.message).toBe(droppedMessage(4800));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fromNow skips existing file content", async () => {
    const { root, overlays } = prepOverlays();
    try {
      const path = filePathIn(overlays.client.upper, "content_log");
      writeFileSync(path, "old1\nold2\nold3\n");
      const sink = LogSink.make();
      const docker: DockerClientShape = {
        ...unusedDocker,
        logLines: (_name, opts) => (opts.follow ? Stream.never : Stream.empty),
      };

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* startTails({
              container: "cg-session-s1",
              overlays,
              files: ["content_log"],
              meta: { sessionId: "s1" },
              fromNow: true,
            });
            yield* Effect.sleep(Duration.millis(30));
            appendFileSync(path, "new1\nnew2\n");
            yield* handle.finish;
          }),
        ).pipe(
          Effect.provideService(DockerClient, docker),
          Effect.provideService(LogSink, sink),
        ),
      );

      const lines = sink.take(100).map((l) => l.message);
      expect(lines).toEqual(["new1", "new2"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("finish flushes dropped markers for every key even when the final read times out", async () => {
    const { root, overlays } = prepOverlays();
    try {
      const baseSink = LogSink.make();
      const flushedKeys: Array<string> = [];
      const sink: LogSinkShape = {
        ...baseSink,
        flushDropped: (key) => {
          flushedKeys.push(key);
          baseSink.flushDropped(key);
        },
      };
      const docker: DockerClientShape = {
        ...unusedDocker,
        // И follow, и финальное (не follow) чтение в `finish` зависают —
        // финальное чтение контейнера само никогда не кончится, сработает
        // `TAIL_FINISH_TIMEOUT`.
        logLines: () => Stream.never,
      };

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* startTails({
              container: "cg-session-s1",
              overlays,
              files: ["content_log"],
              meta: { sessionId: "s1" },
              fromNow: false,
            });
            const finishFiber = yield* handle.finish.pipe(Effect.forkChild);
            yield* TestClock.adjust(
              Duration.sum(
                Duration.fromInputUnsafe(TAIL_FINISH_TIMEOUT),
                Duration.seconds(1),
              ),
            );
            for (let i = 0; i < 300; i++) yield* Effect.yieldNow;
            yield* Fiber.join(finishFiber);
          }),
        ).pipe(
          Effect.provideService(DockerClient, docker),
          Effect.provideService(LogSink, sink),
          Effect.provide(TestClock.layer()),
        ),
      );

      // Таймаут наступил внутри цикла по файлам либо на финальном чтении
      // контейнера — в любом случае оба ключа должны получить flushDropped,
      // а не только тот, что был обработан до таймаута (Issue #4).
      expect(flushedKeys).toContain("cg-session-s1:content_log");
      expect(flushedKeys).toContain("cg-session-s1:out");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Гонку «прервать вызывающий фибер ровно во время настройки startTails»
  // надёжно не воссоздать через реальные таймеры/микротаски чтения файлов
  // (окно — доли миллисекунды: либо интерпретатор прерывает фибер раньше,
  // чем он успел стартовать вовсе, либо настройка уже вся прошла). Поэтому
  // здесь напрямую проверяется та же функция восстановления, которой
  // `startTails` оборачивает свою настройку (`recoverFromSetupFailure`):
  // чистое прерывание должно дойти до вызывающего, а не быть проглочено.
  describe("recoverFromSetupFailure", () => {
    it("propagates a pure interruption instead of swallowing it (Issue #2)", async () => {
      const exit = await Effect.runPromiseExit(
        recoverFromSetupFailure(Cause.interrupt(0), "cg-session-s1"),
      );
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true,
      );
    });

    it("recovers a real failure/defect into a no-op handle (best-effort)", async () => {
      const exit = await Effect.runPromiseExit(
        recoverFromSetupFailure(Cause.die("boom"), "cg-session-s1"),
      );
      expect(Exit.isSuccess(exit)).toBe(true);
    });
  });

  it("no LogSink service → finish is a no-op", async () => {
    const { root, overlays } = prepOverlays();
    try {
      const handle = await Effect.runPromise(
        Effect.scoped(
          startTails({
            container: "cg-session-s1",
            overlays,
            files: ["content_log"],
            meta: { sessionId: "s1" },
            fromNow: false,
          }),
        ).pipe(Effect.provideService(DockerClient, unusedDocker)),
      );
      // unusedDocker падает на любом вызове — то, что это не бросило,
      // доказывает, что без LogSink хвост даже не трогает DockerClient.
      await Effect.runPromise(handle.finish);
      await Effect.runPromise(handle.finish);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
