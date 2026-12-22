// Без React и DOM; наполняется из `useStreamHealth`.
import { STREAM_POINT_SECONDS, type StreamPoint } from "@cg/rpc";
import type { SelkiesSample } from "./selkiesBridge";

const WINDOW_MS = STREAM_POINT_SECONDS * 1000;

export type StreamMeasures = Omit<StreamPoint, "ageMs">;

type Entry = { readonly at: number; readonly sample: SelkiesSample };

/** Сломанные значения Selkies (`NaN`, минус после переподключения) не прошли бы схему RPC. */
const usable = (value: number | null): value is number =>
  value !== null && Number.isFinite(value) && value >= 0;

const mean = (
  entries: ReadonlyArray<Entry>,
  pick: (sample: SelkiesSample) => number | null,
): number | null => {
  const values = entries.map(({ sample }) => pick(sample)).filter(usable);
  return values.length === 0
    ? null
    : values.reduce((sum, value) => sum + value, 0) / values.length;
};

/** `framesDropped` у Selkies — счётчик с открытия статистики; после переподключения — с нуля. */
const droppedPerSecond = (entries: ReadonlyArray<Entry>): number | null => {
  const counted = entries.filter(({ sample }) => usable(sample.framesDropped));
  const first = counted[0];
  const last = counted.at(-1);
  if (first === undefined || last === undefined) return null;
  const seconds = (last.at - first.at) / 1000;
  const dropped = last.sample.framesDropped! - first.sample.framesDropped!;
  return seconds > 0 && dropped > 0 ? dropped / seconds : 0;
};

export function createHealthWindow(): {
  add(at: number, sample: SelkiesSample): void;
  /** Средние за последние `STREAM_POINT_SECONDS`; `null` — свежих выборок нет. */
  recent(now: number): StreamMeasures | null;
  clear(): void;
} {
  let entries: Array<Entry> = [];
  let lastSampleAt: number | null = null;

  return {
    add(at, sample) {
      // Соединение встало — Selkies оставляет прошлую выборку: она бы выдала обрыв за норму.
      if (sample.at !== null && sample.at === lastSampleAt) return;
      lastSampleAt = sample.at;
      entries.push({ at, sample });
    },
    recent(now) {
      entries = entries.filter(({ at }) => at > now - WINDOW_MS);
      if (entries.length === 0) return null;
      return {
        fps: mean(entries, (s) => s.fps),
        encodedFps: mean(entries, (s) => s.encodedFps),
        lossPercent: mean(entries, (s) => s.lossPercent),
        rttMs: mean(entries, (s) => s.rttMs),
        jitterMs: mean(entries, (s) => s.jitterMs),
        decodeMs: mean(entries, (s) => s.decodeMs),
        framesDropped: droppedPerSecond(entries),
        mbps: mean(entries, (s) => s.mbps),
        gpuPercent: mean(entries, (s) => s.gpuPercent),
        cpuPercent: mean(entries, (s) => s.cpuPercent),
      };
    },
    clear() {
      entries = [];
      lastSampleAt = null;
    },
  };
}
