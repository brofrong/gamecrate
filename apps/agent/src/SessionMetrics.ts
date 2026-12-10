// Только счёт; замеры снимает SessionSupervisor, пока жив процесс игры.
// Накопленное уходит целиком раз в METRICS_REPORT и при конце игры.
import type { AgentReport, VramSource } from "@cg/rpc";
import { Duration } from "effect";

export const METRICS_SAMPLE = Duration.seconds(10);
export const METRICS_REPORT = Duration.seconds(60);

export type SessionMetricsReport = Omit<
  Extract<AgentReport, { _tag: "SessionMetrics" }>,
  "_tag" | "sessionId"
>;

/** `null` — поле не удалось снять, остальные идут в счёт. */
export interface MetricsSample {
  readonly vramBytes: number | null;
  readonly vramSource: VramSource;
  readonly ramBytes: number | null;
  readonly cpuCores: number | null;
  readonly gpuUtil: number | null;
}

/** Только время: хвост игры после последнего замера. */
export const EMPTY_SAMPLE: MetricsSample = {
  vramBytes: null,
  vramSource: "gpu_total",
  ramBytes: null,
  cpuCores: null,
  gpuUtil: null,
};

/** По ближайшему рангу. */
const p95 = (values: ReadonlyArray<number>): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(0.95 * sorted.length) - 1] ?? null;
};

/**
 * Вся выборка CPU и GPU держится в памяти ради p95: за 10 часов игры это 3600
 * чисел. `vramSource` — источник замера с пиковой VRAM.
 */
export class MetricsAccumulator {
  private seconds = 0;
  private peakVram: number | null = null;
  private vramSource: VramSource = "gpu_total";
  private peakRam: number | null = null;
  private readonly cpu: Array<number> = [];
  private readonly gpu: Array<number> = [];

  /** `seconds` — время игры с прошлого замера. */
  add(sample: MetricsSample, seconds: number): void {
    this.seconds += Math.max(0, seconds);
    if (
      sample.vramBytes !== null &&
      (this.peakVram === null || sample.vramBytes > this.peakVram)
    ) {
      this.peakVram = sample.vramBytes;
      this.vramSource = sample.vramSource;
    }
    if (
      sample.ramBytes !== null &&
      (this.peakRam === null || sample.ramBytes > this.peakRam)
    )
      this.peakRam = sample.ramBytes;
    if (sample.cpuCores !== null) this.cpu.push(sample.cpuCores);
    if (sample.gpuUtil !== null) this.gpu.push(sample.gpuUtil);
  }

  snapshot(): SessionMetricsReport {
    return {
      gameSeconds: Math.round(this.seconds),
      peakVramBytes: this.peakVram,
      peakRamBytes: this.peakRam,
      cpuCoresP95: p95(this.cpu),
      gpuUtilP95: p95(this.gpu),
      vramSource: this.vramSource,
    };
  }
}

/**
 * `process` — память процессов GPU из `docker top` контейнера, включая
 * кодировщик Selkies (след сессии целиком). Совпадений нет — запасной
 * `gpu_total`: занятое на карте минус занятое до старта игры.
 */
export const sessionVram = (input: {
  readonly processes:
    | ReadonlyArray<{ readonly pid: number; readonly usedBytes: number | null }>
    | undefined;
  readonly pids: ReadonlyArray<number> | undefined;
  readonly gpuUsedBytes: number | null;
  readonly baselineBytes: number | null;
}): { readonly bytes: number | null; readonly source: VramSource } => {
  if (input.processes !== undefined && input.pids !== undefined) {
    const pids = new Set(input.pids);
    let bytes = 0;
    let matched = false;
    for (const process of input.processes)
      if (pids.has(process.pid) && process.usedBytes !== null) {
        bytes += process.usedBytes;
        matched = true;
      }
    if (matched) return { bytes, source: "process" };
  }
  return {
    bytes:
      input.gpuUsedBytes === null || input.baselineBytes === null
        ? null
        : Math.max(0, input.gpuUsedBytes - input.baselineBytes),
    source: "gpu_total",
  };
};
