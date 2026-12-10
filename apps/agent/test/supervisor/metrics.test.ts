// Замеры ресурсов игры.
import { describe, expect, it } from "bun:test";
import type { AgentReport } from "@cg/rpc";
import { Effect } from "effect";
import {
  MiB,
  smiLine,
  gpuProcessesXml,
  type Fake,
  run,
  startReady,
} from "./harness";

describe("session metrics", () => {
  /** Отчёты замеров и игры (без этапов и heartbeat'ов). */
  const metricsAndGame = (reports: ReadonlyArray<AgentReport>) =>
    reports.filter(
      (report) =>
        report._tag === "SessionMetrics" ||
        report._tag === "GameState" ||
        report._tag === "Stopped",
    );

  /** Карта занята на 300 МиБ до игры, контейнер — PID 42 и 43. */
  const playing = (fake: Fake) => {
    const m = fake.state.metrics;
    m.memoryBytes = 2048 * MiB;
    // 25 с CPU за 120 с системного времени на 12 ядрах — 2,5 ядра.
    m.cpuStep = 25_000_000_000;
    m.topPids = [42, 43];
    m.gpuProcesses = gpuProcessesXml([
      [42, "C+G", 1885],
      [43, "G", 15],
      [7, "G", 40],
    ]);
  };

  it("game run sends SessionMetrics every 60 s and on exit", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          expect(metricsAndGame(yield* h.drainAll)).toEqual([
            { _tag: "GameState", sessionId: "s1", running: true },
          ]);
          // База `gpu_total` снята при старте игры (300 МиБ); дальше карта занята сильнее.
          h.fake.state.metrics.smi = smiLine(2300, 87);
          yield* h.tick("50 seconds");
          expect(metricsAndGame(yield* h.drainAll)).toEqual([]);
          yield* h.tick("10 seconds");
          const minute: Extract<AgentReport, { _tag: "SessionMetrics" }> = {
            _tag: "SessionMetrics",
            sessionId: "s1",
            gameSeconds: 60,
            peakVramBytes: 1900 * MiB,
            peakRamBytes: 2048 * MiB,
            cpuCoresP95: 2.5,
            gpuUtilP95: 87,
            vramSource: "process",
          };
          expect(metricsAndGame(yield* h.drainAll)).toEqual([minute]);
          h.fake.state.game = false;
          yield* h.tick("5 seconds");
          expect(metricsAndGame(yield* h.drainAll)).toEqual([
            { ...minute, gameSeconds: 65 },
            {
              _tag: "GameState",
              sessionId: "s1",
              running: false,
              end: "unknown",
            },
          ]);
          // Игра закрылась — замеры кончились.
          const calls = h.fake.state.metrics.statsCalls;
          yield* h.tick("60 seconds");
          expect(h.fake.state.metrics.statsCalls).toBe(calls);
          expect(
            (yield* h.drainAll).filter((r) => r._tag === "SessionMetrics"),
          ).toEqual([]);
        }),
      playing,
    ));

  it("slow samples keep the 10 s grid and the report at 60 s of play", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          // Каждый замер «идёт» 3 с: сетка замеров и отчёт от него не сдвигаются.
          h.fake.state.metrics.statsDelay = "3 seconds";
          yield* startReady(h);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          yield* h.drainAll;
          // Замеры начинаются в 10, 20, … 60 с игры и кончаются через 3 с.
          for (let i = 0; i < 62; i++) yield* h.tick("1 second");
          expect(
            (yield* h.drainAll).filter((r) => r._tag === "SessionMetrics"),
          ).toEqual([]);
          const callsBeforeReport = h.fake.state.metrics.statsCalls;
          yield* h.tick("1 second");
          expect(
            (yield* h.drainAll).filter((r) => r._tag === "SessionMetrics"),
          ).toEqual([expect.objectContaining({ gameSeconds: 63 })]);
          // Начальный снимок CPU + 6 замеров.
          expect(callsBeforeReport).toBe(7);
          // Следующий отчёт — через 60 с после первого, а не через 6 замеров по 13 с.
          for (let i = 0; i < 60; i++) yield* h.tick("1 second");
          expect(
            (yield* h.drainAll).filter((r) => r._tag === "SessionMetrics"),
          ).toEqual([expect.objectContaining({ gameSeconds: 123 })]);
        }),
      playing,
    ));

  it("stop mid-game sends the last SessionMetrics before Stopped", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          yield* h.tick("20 seconds");
          yield* h.drainAll;
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          h.fake.state.cloud = 1;
          yield* h.tick("2 seconds");
          expect(metricsAndGame(yield* h.drainAll)).toEqual([
            {
              _tag: "SessionMetrics",
              sessionId: "s1",
              gameSeconds: 20,
              peakVramBytes: 1900 * MiB,
              peakRamBytes: 2048 * MiB,
              cpuCoresP95: 2.5,
              gpuUtilP95: 0,
              vramSource: "process",
            },
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: true,
              profileSaved: true,
            },
          ]);
        }),
      playing,
    ));

  it("container pids not on the GPU fall back to gpu_total", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          h.fake.state.metrics.smi = smiLine(2300, 87);
          h.fake.state.metrics.topPids = [500, 501];
          yield* h.tick("10 seconds");
          h.fake.state.game = false;
          yield* h.tick("5 seconds");
          expect(
            (yield* h.drainAll).filter((r) => r._tag === "SessionMetrics"),
          ).toEqual([
            expect.objectContaining({
              peakVramBytes: 2000 * MiB,
              vramSource: "gpu_total",
            }),
          ]);
        }),
      playing,
    ));

  it("failed samples give null fields and keep the session", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          const m = h.fake.state.metrics;
          m.statsFail = true;
          m.topFail = true;
          m.smi = undefined;
          m.gpuProcesses = undefined;
          yield* h.tick("60 seconds");
          expect(
            (yield* h.drainAll).filter((r) => r._tag === "SessionMetrics"),
          ).toEqual([
            {
              _tag: "SessionMetrics",
              sessionId: "s1",
              gameSeconds: 60,
              peakVramBytes: null,
              peakRamBytes: null,
              cpuCoresP95: null,
              gpuUtilP95: null,
              vramSource: "gpu_total",
            },
          ]);
          // Шесть сбойных замеров подряд с тем же набором источников — одно
          // предупреждение, а не строка каждые 10 с.
          expect(
            h.fake.state.logged.filter((line) =>
              line.includes("Session metrics sample failed"),
            ).length,
          ).toBe(1);
          expect((yield* h.supervisor.snapshot)[0]?.gameRunning).toBe(true);
        }),
      playing,
    ));

  it("warns again only when the set of failing sources changes", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          const m = h.fake.state.metrics;
          const warnings = () =>
            h.fake.state.logged.filter((line) =>
              line.includes("Session metrics sample failed"),
            ).length;
          m.gpuProcesses = undefined;
          yield* h.tick("30 seconds");
          expect(warnings()).toBe(1);
          m.topFail = true;
          yield* h.tick("30 seconds");
          expect(warnings()).toBe(2);
          m.topFail = false;
          yield* h.tick("30 seconds");
          expect(warnings()).toBe(3);
        }),
      playing,
    ));
});
