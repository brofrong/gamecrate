// Буфер логов перед `agent.logs`. Хвосты файлов и контейнеров ограничены по
// скорости, иначе зависший процесс или спам в stdout переполнит канал к
// оркестратору. Маскирование и обрезка — здесь, одно место для всех источников.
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

export const LOG_BUFFER_MAX_LINES = 20_000;
export const LOG_BUFFER_MAX_BYTES = 8 * 1024 * 1024;

/** Общий потолок — один ключ на хвосты всех источников. */
const SERVER_KEY = "*";

export interface LogSinkShape {
  /** Строка самого агента: без потолка скорости. */
  readonly push: (line: LogLine) => void;
  /** Строка хвоста файла/контейнера: 200/с на `key`, 500/с суммарно по всем ключам. */
  readonly pushTailed: (key: string, line: LogLine) => void;
  /**
   * Дедуплицирует: пароль сессии добавляется на каждый `launch` и ещё раз при
   * `adoptRunning`, без этого список рос бы без предела на долго живущем агенте.
   */
  readonly addSecret: (value: string) => void;
  /**
   * Строки маскируются при вставке, а не при чтении, поэтому после сессии её
   * пароль в списке — лишний риск и лишняя работа на каждой строке.
   */
  readonly removeSecret: (value: string) => void;
  readonly take: (max: number) => Array<LogLine>;
  readonly putBack: (lines: ReadonlyArray<LogLine>) => void;
  readonly pending: () => number;
  /**
   * Зовётся, когда хвост закончился: иначе маркер пропуска ждал бы следующей
   * строки ключа, которой не будет. Забывает состояние ключа, иначе оно росло бы
   * по числу уникальных хвостов.
   */
  readonly flushDropped: (key: string) => void;
  /** Живой список (видит позже добавленные): `agentLogger` маскирует им `fields`. */
  readonly secrets: () => ReadonlyArray<string>;
}

/** Как у DbLogger оркестратора: без `JSON.stringify` всей строки. */
const lineBytes = (line: LogLine): number =>
  line.message.length + (line.fields ? JSON.stringify(line.fields).length : 0);

/** Все `Redacted` конфига: токен сервера, ключи S3, ключ профиля. */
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

  /** `now` — часы ограничителя скорости, подменяются в тестах. */
  static readonly make = (
    secrets: ReadonlyArray<string> = [],
    now: () => number = Date.now,
  ): LogSinkShape => {
    const secretList = [...secrets];
    const sourceLimiter = new RateLimiter(TAIL_RATE_PER_SOURCE);
    const serverLimiter = new RateLimiter(TAIL_RATE_PER_SERVER);
    /** У `serverLimiter` один ключ на всех, поэтому его отказы по ключам хвостов считаются здесь. */
    const serverDropsByKey = new Map<string, number>();
    /** Маркер пропуска идёт с `source`/`stream` последней строки ключа. */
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

    /** Без забывания ключа: из `pushTailed` хвост ещё жив, окно скорости нужно дальше. */
    const emitDroppedMarker = (key: string): void => {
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

    const flushDropped = (key: string): void => {
      emitDroppedMarker(key);
      // Общий ключ `serverLimiter` не трогаем: он один на все источники.
      sourceLimiter.forget(key);
      tailMeta.delete(key);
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
        emitDroppedMarker(key);
        buffer.push(sanitize(line));
      },
      addSecret: (value) => {
        if (!secretList.includes(value)) secretList.push(value);
      },
      removeSecret: (value) => {
        const i = secretList.indexOf(value);
        if (i !== -1) secretList.splice(i, 1);
      },
      take: (max) => buffer.take(max),
      putBack: (lines) => buffer.putBack(lines),
      pending: () => buffer.length,
      flushDropped,
      secrets: () => secretList,
    };
  };
}

/**
 * Ниже Info не копим, как DbLogger оркестратора. `fields` маскируются здесь
 * точными секретами `sink.secrets()` (иначе только общей regex-маскировкой);
 * список читается на каждый вызов, чтобы видеть позже добавленные.
 */
export const agentLogger = (sink: LogSinkShape): Logger.Logger<unknown, void> =>
  Logger.make((options) => {
    if (!LogLevel.isGreaterThanOrEqualTo(options.logLevel, "Info")) return;
    const { message, fields } = logMessageParts(
      options.message,
      options.cause,
      sink.secrets(),
    );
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

/** Ставится в `main.ts` до прочих слоёв, чтобы в буфер попадали и их фоновые fiber. */
export const loggerLayer: Layer.Layer<never, never, LogSink> = Logger.layer(
  [Effect.map(LogSink, agentLogger)],
  { mergeWithExisting: true },
);
