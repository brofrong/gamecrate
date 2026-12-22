// Качество стрима: что измерил браузер игрока и сколько кадров игра показала на сервере.
import { Schema } from "effect";

/** Точка браузера — среднее за столько секунд; с тем же шагом агент меряет кадры игры. */
export const STREAM_POINT_SECONDS = 5;

/** Без связи браузер копит точки; больше этого в одном запросе не бывает. */
export const MAX_STREAM_POINTS = 60;

/** Границы — от чужого клиента: в базе `real`. `null` — замера нет. */
const Measure = Schema.NullOr(
  Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
);

/**
 * `fps` — кадров дошло до браузера, `encodedFps` — отправил сервер. Второе почти всегда 60: Selkies
 * повторяет прошлый кадр, если игра не нарисовала новый, поэтому о скорости игры оно не говорит.
 * `framesDropped` — кадров в секунду, которые браузер получил, но не успел показать.
 * `gpuPercent`, `cpuPercent` — сервер целиком.
 */
const measures = {
  fps: Measure,
  encodedFps: Measure,
  lossPercent: Measure,
  rttMs: Measure,
  jitterMs: Measure,
  decodeMs: Measure,
  framesDropped: Measure,
  mbps: Measure,
  gpuPercent: Measure,
  cpuPercent: Measure,
};

/** `ageMs` — сколько назад снята точка: часам браузера не верим. */
export const StreamPoint = Schema.Struct({
  ageMs: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 60 * 60 * 1000 }),
  ),
  ...measures,
});
export type StreamPoint = typeof StreamPoint.Type;

/** Показанные игрой кадры: в секунду и самая длинная пауза между соседними. */
export const GameFrames = Schema.Struct({
  fps: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 10_000 })),
  maxGapMs: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 1_000_000 }),
  ),
});
export type GameFrames = typeof GameFrames.Type;

/** `at` — ISO, время сервера; оба ряда по возрастанию. */
export const SessionHealth = Schema.Struct({
  stream: Schema.Array(Schema.Struct({ at: Schema.String, ...measures })),
  game: Schema.Array(
    Schema.Struct({ at: Schema.String, ...GameFrames.fields }),
  ),
});
export type SessionHealth = typeof SessionHealth.Type;
