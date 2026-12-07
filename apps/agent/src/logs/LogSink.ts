// LogSink: буфер строк лога агента перед отправкой оркестратору (`agent.logs`,
// спека 2026-12-07 «Логи в админке» §«Доставка с агента»). Своя строка агента
// (`push`, из `agentLogger`) не ограничена по скорости; хвост файла/контейнера
// (`pushTailed`, Task 6) — да, иначе зависший процесс или спам в stdout
// переполнит канал к оркестратору. Все строки маскируются (`maskSecrets` с
// секретами конфига агента) и обрезаются (`truncateLine`) здесь, один раз,
// независимо от источника.
import {
  droppedMessage,
  LogBuffer,
  type LogLevelName,
  type LogLine,
  type LogSource,
  logMessageParts,
  maskSecrets,
  truncateLine,
} from "@cg/rpc";
import { Context, Effect, Layer, Logger, LogLevel, Redacted } from "effect";
import { AgentConfig, type AgentConfigValues } from "../config";
import {
  RateLimiter,
  TAIL_RATE_PER_SERVER,
  TAIL_RATE_PER_SOURCE,
} from "./rateLimit";

/** Буфер в памяти — не больше стольки строк и стольки байт. */
export const LOG_BUFFER_MAX_LINES = 20_000;
export const LOG_BUFFER_MAX_BYTES = 8 * 1024 * 1024;

/** Единый ключ ограничителя общего потолка (хвосты всех источников вместе). */
const SERVER_KEY = "*";

export interface LogSinkShape {
  /** Своя строка агента (из `agentLogger`): без потолка скорости. */
  readonly push: (line: LogLine) => void;
  /** Строка хвоста файла/контейнера: 200/с на `key`, 500/с суммарно по всем ключам. */
  readonly pushTailed: (key: string, line: LogLine) => void;
  /** Ещё одно точное значение секрета для маскирования (например, посеянный вход Steam). */
  readonly addSecret: (value: string) => void;
  readonly take: (max: number) => Array<LogLine>;
  readonly putBack: (lines: ReadonlyArray<LogLine>) => void;
  readonly pending: () => number;
  /**
   * Немедленно вставить маркер пропуска (`droppedMessage`) по `key`, если
   * потолок скорости что-то выбросил по нему — иначе он ждал бы следующую
   * пропущенную строку этого ключа, которой может и не быть (хвост
   * закончился, Task 6: контейнер/файл перестал писать).
   */
  readonly flushDropped: (key: string) => void;
}

/** Размер строки для предела буфера — как у DbLogger оркестратора, без похода в полный JSON.stringify. */
const lineBytes = (line: LogLine): number =>
  line.message.length + (line.fields ? JSON.stringify(line.fields).length : 0);

/** Секреты конфигурации агента — все значения `Redacted` (токен сервера, ключи S3, ключ профиля). */
const configSecrets = (config: AgentConfigValues): ReadonlyArray<string> =>
  Object.values(config)
    .filter((value): value is Redacted.Redacted<string> =>
      Redacted.isRedacted(value),
    )
    .map((value) => Redacted.value(value));

export class LogSink extends Context.Service<LogSink, LogSinkShape>()(
  "cg/agent/LogSink",
) {
  static readonly layer: Layer.Layer<LogSink, never, AgentConfig> =
    Layer.effect(
      LogSink,
      Effect.map(AgentConfig, (config) => LogSink.make(configSecrets(config))),
    );

  /** Для тестов и `layer`: `now` — часы ограничителя скорости (детерминизм тестов 200/с и 500/с). */
  static readonly make = (
    secrets: ReadonlyArray<string> = [],
    now: () => number = Date.now,
  ): LogSinkShape => {
    const secretList = [...secrets];
    const sourceLimiter = new RateLimiter(TAIL_RATE_PER_SOURCE);
    const serverLimiter = new RateLimiter(TAIL_RATE_PER_SERVER);
    /** Сколько строк выбросил общий потолок по ключу (у serverLimiter свой ключ один на всех). */
    const serverDropsByKey = new Map<string, number>();
    /** `source`/`stream` последней строки ключа — маркер пропуска идёт с тем же. */
    const tailMeta = new Map<
      string,
      { readonly source: LogSource; readonly stream?: string }
    >();

    const buffer = new LogBuffer<LogLine>({
      maxItems: LOG_BUFFER_MAX_LINES,
      maxBytes: LOG_BUFFER_MAX_BYTES,
      sizeOf: lineBytes,
      dropped: (n) => ({
        at: new Date(now()).toISOString(),
        source: "agent",
        level: "Warn",
        message: droppedMessage(n),
      }),
    });

    const sanitize = (line: LogLine): LogLine => ({
      ...line,
      message: truncateLine(maskSecrets(line.message, secretList)),
    });

    const flushDropped = (key: string): void => {
      const n =
        sourceLimiter.takeDropped(key) + (serverDropsByKey.get(key) ?? 0);
      serverDropsByKey.delete(key);
      if (n === 0) return;
      const meta = tailMeta.get(key);
      buffer.push({
        at: new Date(now()).toISOString(),
        source: meta?.source ?? "container",
        ...(meta?.stream !== undefined && { stream: meta.stream }),
        level: "Warn",
        message: droppedMessage(n),
      });
    };

    return {
      push: (line) => buffer.push(sanitize(line)),
      pushTailed: (key, line) => {
        tailMeta.set(key, {
          source: line.source,
          ...(line.stream !== undefined && { stream: line.stream }),
        });
        const t = now();
        if (!sourceLimiter.allow(key, t)) return;
        if (!serverLimiter.allow(SERVER_KEY, t)) {
          serverDropsByKey.set(key, (serverDropsByKey.get(key) ?? 0) + 1);
          return;
        }
        flushDropped(key);
        buffer.push(sanitize(line));
      },
      addSecret: (value) => secretList.push(value),
      take: (max) => buffer.take(max),
      putBack: (lines) => buffer.putBack(lines),
      pending: () => buffer.length,
      flushDropped,
    };
  };
}

/**
 * Logger агента в буфер: уровни ниже Info — не копим (как у DbLogger
 * оркестратора — `Debug`/`Trace` в проде не нужны, а объём только растёт).
 * `sessionId`/`jobId` (→ `installJobId`) — из полей сообщения, если они там
 * есть (большинство строк агента их несёт — сессии, установки). Маскирование
 * текста и обрезка — внутри `sink.push` (одно место для всех источников).
 */
export const agentLogger = (sink: LogSinkShape): Logger.Logger<unknown, void> =>
  Logger.make((options) => {
    if (!LogLevel.isGreaterThanOrEqualTo(options.logLevel, "Info")) return;
    const { message, fields } = logMessageParts(options.message, options.cause);
    const sessionId = fields?.sessionId;
    const jobId = fields?.jobId;
    sink.push({
      at: options.date.toISOString(),
      source: "agent",
      level: options.logLevel as LogLevelName,
      message,
      ...(fields !== undefined && { fields }),
      ...(typeof sessionId === "string" && { sessionId }),
      ...(typeof jobId === "string" && { installJobId: jobId }),
    });
  });

/**
 * Логгер агента поверх консольного (спека: «логи всех слоёв» — ставится в
 * `main.ts` до построения прочих слоёв, чтобы и их фоновые fiber попадали в
 * буфер).
 */
export const loggerLayer: Layer.Layer<never, never, LogSink> = Logger.layer(
  [Effect.map(LogSink, agentLogger)],
  { mergeWithExisting: true },
);
