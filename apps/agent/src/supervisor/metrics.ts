// Замеры ресурсов игры сессии (`SessionMetrics`).
import { Clock, Duration, Effect } from "effect";
import type { ContainerStats } from "../DockerClient";
import { parseGpuProcesses, parseNvidiaSmi } from "../hostProbe";
import {
  EMPTY_SAMPLE,
  METRICS_REPORT,
  METRICS_SAMPLE,
  type MetricsSample,
  sessionVram,
} from "../SessionMetrics";
import type { SupervisorBase } from "./deps";
import type { GameMetrics, Session } from "./session";

export const makeMetrics = ({
  docker,
  probe,
  emit,
}: Pick<SupervisorBase, "docker" | "probe" | "emit">) => {
  /** Занятая память и загрузка первой GPU по `nvidia-smi`; не ответил — `null`. */
  const gpuNow = probe.nvidiaSmi.pipe(
    Effect.map((csv) => {
      const gpu = csv === undefined ? undefined : parseNvidiaSmi(csv)[0];
      return {
        usedBytes: gpu?.memoryUsedBytes ?? null,
        util: gpu?.utilPercent ?? null,
      };
    }),
  );

  /** Снимок `docker stats`; сбой — `undefined` и причина в `failed`. */
  const statsOf = (session: Session, failed: Array<string>) =>
    docker.stats(session.name).pipe(
      Effect.map((stats): ContainerStats | undefined => stats),
      Effect.catchTag("DockerError", (error) =>
        Effect.sync(() => {
          failed.push(`stats: ${error.message}`);
          return undefined;
        }),
      ),
    );

  /**
   * Один замер контейнера сессии. Сбой любого источника — `null` в его полях;
   * сессию это не трогает. Предупреждение — только когда набор сбойных
   * источников сменился (`state.failing`): иначе постоянный сбой (например,
   * `nvidia-smi -d PIDS` на драйвере 595) давал строку каждые 10 с. CPU в
   * ядрах — разность с прошлым снимком `state.prev`
   * (`Δcpu / Δsystem × ядер`).
   */
  const takeSample = (
    session: Session,
    baselineBytes: number | null,
    state: { prev: ContainerStats | undefined; failing: string },
  ) =>
    Effect.gen(function* () {
      const failed: Array<string> = [];
      const stats = yield* statsOf(session, failed);
      const pids = yield* docker.top(session.name).pipe(
        Effect.map((pids): ReadonlyArray<number> | undefined => pids),
        Effect.catchTag("DockerError", (error) =>
          Effect.sync(() => {
            failed.push(`top: ${error.message}`);
            return undefined;
          }),
        ),
      );
      const xml = yield* probe.nvidiaSmiProcesses;
      if (xml === undefined) failed.push("nvidia-smi processes");
      const gpu = yield* gpuNow;
      if (gpu.usedBytes === null && gpu.util === null)
        failed.push("nvidia-smi");
      let cpuCores: number | null = null;
      if (stats !== undefined && state.prev !== undefined) {
        const system = stats.systemNanos - state.prev.systemNanos;
        const used = stats.cpuNanos - state.prev.cpuNanos;
        if (system > 0 && used >= 0)
          cpuCores = (used / system) * stats.onlineCpus;
      }
      if (stats !== undefined) state.prev = stats;
      const vram = sessionVram({
        processes: xml === undefined ? undefined : parseGpuProcesses(xml),
        pids,
        gpuUsedBytes: gpu.usedBytes,
        baselineBytes,
      });
      // Ключ — имена источников без текста ошибки (он может меняться).
      const failing = failed.map((reason) => reason.split(":")[0]).join("|");
      const changed = failing !== state.failing;
      state.failing = failing;
      if (failed.length > 0 && changed)
        yield* Effect.logWarning("Session metrics sample failed", {
          sessionId: session.sessionId,
          failed,
        });
      return {
        vramBytes: vram.bytes,
        vramSource: vram.source,
        ramBytes: stats?.memoryBytes ?? null,
        cpuCores,
        gpuUtil: gpu.util,
      } satisfies MetricsSample;
    });

  const emitMetrics = (session: Session, metrics: GameMetrics) =>
    emit({
      _tag: "SessionMetrics",
      sessionId: session.sessionId,
      ...metrics.acc.snapshot(),
    });

  /**
   * Итоговый `SessionMetrics` (игра закрылась или остановка): хвост игры после
   * последнего замера идёт во время, замеры сессии на этом кончаются.
   */
  const finalMetrics = (session: Session) =>
    Effect.gen(function* () {
      const metrics = session.metrics;
      if (metrics === undefined) return;
      session.metrics = undefined;
      const now = yield* Clock.currentTimeMillis;
      metrics.acc.add(EMPTY_SAMPLE, (now - metrics.lastAt) / 1000);
      metrics.lastAt = now;
      yield* emitMetrics(session, metrics);
    });

  /**
   * Замеры, пока игра идёт: база `gpu_total` (занятая на карте память) — на
   * старте игры, затем замер по сетке METRICS_SAMPLE от старта игры (время
   * самого замера — docker и два nvidia-smi — не сдвигает сетку; замер дольше
   * периода — следующий сразу) и отчёт, как только с прошлого прошло
   * METRICS_REPORT (по часам, а не по числу замеров). Прерывается вместе с
   * `watchGame` (scope `lifecycle`).
   */
  const sampleGame = (session: Session, metrics: GameMetrics) =>
    Effect.gen(function* () {
      const samplePeriod = Duration.toMillis(METRICS_SAMPLE);
      const reportPeriod = Duration.toMillis(METRICS_REPORT);
      const startedAt = metrics.lastAt;
      let nextSampleAt = startedAt + samplePeriod;
      let nextReportAt = startedAt + reportPeriod;
      const baseline = (yield* gpuNow).usedBytes;
      const state = { prev: yield* statsOf(session, []), failing: "" };
      while (true) {
        const wait = nextSampleAt - (yield* Clock.currentTimeMillis);
        if (wait > 0) yield* Effect.sleep(Duration.millis(wait));
        const sample = yield* takeSample(session, baseline, state);
        // Итог уже отправлен (игра закрылась) — дальше не считаем.
        if (session.metrics !== metrics) return;
        const now = yield* Clock.currentTimeMillis;
        metrics.acc.add(sample, (now - metrics.lastAt) / 1000);
        metrics.lastAt = now;
        nextSampleAt = Math.max(nextSampleAt + samplePeriod, now);
        if (now >= nextReportAt) {
          yield* emitMetrics(session, metrics);
          nextReportAt += reportPeriod;
          if (nextReportAt <= now) nextReportAt = now + reportPeriod;
        }
      }
    });

  return { gpuNow, statsOf, takeSample, emitMetrics, finalMetrics, sampleGame };
};

export type Metrics = ReturnType<typeof makeMetrics>;
