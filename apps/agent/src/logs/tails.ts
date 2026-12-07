// Хвосты файлов журналов Steam и вывода контейнера — в LogSink, с
// дочитыванием до конца перед удалением контейнера (Task 6, спека
// 2026-12-07 «Логи в админке» §«Хвосты файлов Steam и вывода контейнеров»).
// Файлы Steam (`content_log`, `connection_log`, `cloud_log`) опрашиваются
// раз в `TAIL_POLL` — Steam не умеет сигнализировать о новых строках сам;
// вывод контейнера — `DockerClient.logLines` (follow). Это журналирование
// по природе best-effort: без сервиса `LogSink` (агент без центральных
// логов) `startTails` ничего не делает, а любая ошибка внутри поглощается
// (один `Effect.logWarning`, не падение) — установку или сессию уронить
// хвост не может.
import { open as openAsync, stat as statAsync } from "node:fs/promises";
import { join } from "node:path";
import type { LogLine } from "@cg/rpc";
import { Duration, Effect, Fiber, Option, Scope, Stream } from "effect";
import {
  compareDockerTs,
  DockerClient,
  type DockerLogLine,
} from "../DockerClient";
import type { Overlays } from "../Overlay";
import { LogSink } from "./LogSink";

/** Файлы журнала Steam по роли: у установки нет `cloud_log` (нет синхронизации облака). */
export const STEAM_LOG_FILES = {
  install: ["content_log", "connection_log"],
  session: ["content_log", "connection_log", "cloud_log"],
} as const;

/** Опрос файлов — раз в секунду: Steam не даёт знать о новых строках сам. */
export const TAIL_POLL: Duration.Input = "1 second";

/**
 * `handle.finish` — не дольше этого: зависший `docker logs` или чтение файла
 * не должны держать удаление контейнера/сессии дольше разумного.
 */
export const TAIL_FINISH_TIMEOUT: Duration.Input = Duration.seconds(10);

export interface FileTailState {
  readonly offset: number;
  readonly partial: string;
}

const noTail: FileTailState = { offset: 0, partial: "" };

const statSafe = (
  path: string,
): Promise<{ readonly size: number } | undefined> =>
  statAsync(path).then(
    (info) => ({ size: info.size }),
    () => undefined,
  );

/** Размер файла, нет файла — 0. */
const sizeOf = (path: string): Effect.Effect<number> =>
  Effect.promise(async () => (await statSafe(path))?.size ?? 0);

/**
 * Новые строки файла `path` с `state.offset`. Нет файла — пусто, состояние
 * не меняется. Файл стал короче `offset` (Steam начал журнал заново) —
 * читать с начала, старый `partial` отбрасывается (относился к прежнему
 * файлу). Неполная последняя строка ждёт в `state.partial` до следующего
 * вызова. Файл есть, но прочитать не удалось (гонка с удалением и т. п.) —
 * пусто, состояние без изменений (считается, что строк не было — следующий
 * опрос попробует снова c тем же `offset`).
 */
export const readNew = (
  path: string,
  state: FileTailState,
): Effect.Effect<{
  readonly lines: ReadonlyArray<string>;
  readonly state: FileTailState;
}> =>
  Effect.promise(async () => {
    const info = await statSafe(path);
    if (info === undefined) return { lines: [], state };
    const restarted = info.size < state.offset;
    const offset = restarted ? 0 : state.offset;
    const partial = restarted ? "" : state.partial;
    if (info.size <= offset) return { lines: [], state: { offset, partial } };
    try {
      const handle = await openAsync(path, "r");
      try {
        const length = info.size - offset;
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, offset);
        const text = partial + buffer.toString("utf8");
        const parts = text.split("\n");
        const tail = parts.pop() ?? "";
        return { lines: parts, state: { offset: info.size, partial: tail } };
      } finally {
        await handle.close();
      }
    } catch {
      return { lines: [], state: { offset, partial } };
    }
  });

/**
 * Начальный `offset` того же файла в lower (после copy-up upper получает
 * ровно это содержимое шаблона байт-в-байт) — так строки шаблона не
 * повторяются как «новые». Нет файла в lower — 0.
 */
export const initialOffset = (lowerPath: string): Effect.Effect<number> =>
  sizeOf(lowerPath);

const logPath = (layerDir: string, file: string): string =>
  join(layerDir, "logs", `${file}.txt`);

export interface TailSpec {
  readonly container: string;
  readonly overlays: Overlays;
  readonly files: ReadonlyArray<string>;
  /** Привязка строк (спека §1: `LogLine.sessionId`/`installJobId`). */
  readonly meta: {
    readonly sessionId?: string;
    readonly installJobId?: string;
  };
  /** Сессия подхвачена после рестарта агента — файлы с текущего размера, контейнер с `since = сейчас`. */
  readonly fromNow: boolean;
}

export interface TailHandle {
  /** Остановить опрос/follow, дочитать до конца, отдать в `LogSink`. Безопасно звать дважды. */
  readonly finish: Effect.Effect<void>;
}

/** Только определённые поля — `Schema.optional` не ждёт ключ со значением `undefined`. */
const metaFields = (
  meta: TailSpec["meta"],
): Pick<LogLine, "sessionId" | "installJobId"> => ({
  ...(meta.sessionId !== undefined ? { sessionId: meta.sessionId } : {}),
  ...(meta.installJobId !== undefined
    ? { installJobId: meta.installJobId }
    : {}),
});

/** Хвосты файлов Steam контейнера и его вывода в `LogSink`, пока не позвали `finish`. */
export const startTails = (
  spec: TailSpec,
): Effect.Effect<TailHandle, never, Scope.Scope | DockerClient> =>
  Effect.gen(function* () {
    const sinkOption = yield* Effect.serviceOption(LogSink);
    if (Option.isNone(sinkOption)) return { finish: Effect.void };
    const sink = sinkOption.value;
    const docker = yield* DockerClient;
    const scope = yield* Effect.scope;
    const meta = metaFields(spec.meta);

    const fileKey = (file: string) => `${spec.container}:${file}`;
    const outKey = `${spec.container}:out`;

    const fileStates = new Map<string, FileTailState>();
    for (const file of spec.files) {
      const offset = spec.fromNow
        ? yield* sizeOf(logPath(spec.overlays.client.upper, file))
        : yield* initialOffset(logPath(spec.overlays.client.lower, file));
      fileStates.set(file, { offset, partial: "" });
    }

    /** Время последней отданной строки контейнера — для `since`/отсечения в `finish`. */
    let lastContainerAt: string | undefined;

    const pushFileLine = (file: string, text: string) =>
      Effect.sync(() =>
        sink.pushTailed(fileKey(file), {
          at: new Date().toISOString(),
          source: "steam",
          stream: file,
          level: "Info",
          message: text,
          ...meta,
        }),
      );

    const pushContainerLine = (line: DockerLogLine) =>
      Effect.sync(() => {
        lastContainerAt = line.at;
        sink.pushTailed(outKey, {
          at: line.at,
          source: "container",
          stream: line.stream,
          level: "Info",
          message: line.text,
          ...meta,
        });
      });

    const pollFilesOnce = Effect.forEach(
      spec.files,
      (file) =>
        Effect.gen(function* () {
          const state = fileStates.get(file) ?? noTail;
          const { lines, state: next } = yield* readNew(
            logPath(spec.overlays.client.upper, file),
            state,
          );
          fileStates.set(file, next);
          for (const text of lines) yield* pushFileLine(file, text);
        }),
      { discard: true },
    );

    // Первый опрос — сразу при форке (без ожидания первого TAIL_POLL): тесты
    // и подхваченные после рестарта сессии не должны ждать секунду вслепую.
    const filesFiber = yield* Effect.forkIn(
      pollFilesOnce.pipe(
        Effect.andThen(Effect.sleep(TAIL_POLL)),
        Effect.forever,
        Effect.catchCause((cause) =>
          Effect.logWarning("Steam log tail failed", {
            container: spec.container,
            error: String(cause),
          }),
        ),
      ),
      scope,
    );

    const since = spec.fromNow ? Date.now() / 1000 : undefined;
    const followFiber = yield* Effect.forkIn(
      docker
        .logLines(spec.container, {
          follow: true,
          ...(since !== undefined ? { since } : {}),
        })
        .pipe(
          Stream.runForEach(pushContainerLine),
          Effect.catchCause((cause) =>
            Effect.logWarning("Container output tail failed", {
              container: spec.container,
              error: String(cause),
            }),
          ),
        ),
      scope,
    );

    let finished = false;
    const finish: Effect.Effect<void> = Effect.suspend(() => {
      if (finished) return Effect.void;
      finished = true;
      return Effect.gen(function* () {
        yield* Fiber.interrupt(filesFiber);
        yield* Fiber.interrupt(followFiber);
        for (const file of spec.files) {
          const state = fileStates.get(file) ?? noTail;
          const { lines } = yield* readNew(
            logPath(spec.overlays.client.upper, file),
            state,
          );
          for (const text of lines) yield* pushFileLine(file, text);
          sink.flushDropped(fileKey(file));
        }
        const sinceAfterLast =
          lastContainerAt !== undefined
            ? Math.floor(Date.parse(lastContainerAt) / 1000)
            : undefined;
        yield* docker
          .logLines(spec.container, {
            follow: false,
            ...(sinceAfterLast !== undefined ? { since: sinceAfterLast } : {}),
          })
          .pipe(
            Stream.filter(
              (line) =>
                lastContainerAt === undefined ||
                compareDockerTs(line.at, lastContainerAt) > 0,
            ),
            Stream.runForEach(pushContainerLine),
            Effect.ignore,
          );
        sink.flushDropped(outKey);
      }).pipe(
        Effect.timeoutOrElse({
          duration: TAIL_FINISH_TIMEOUT,
          orElse: () =>
            Effect.logWarning("Tail finish timed out", {
              container: spec.container,
            }),
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning("Tail finish failed", {
            container: spec.container,
            error: String(cause),
          }),
        ),
      );
    });

    return { finish };
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Starting tails failed", {
        container: spec.container,
        error: String(cause),
      }).pipe(Effect.as({ finish: Effect.void })),
    ),
  );
