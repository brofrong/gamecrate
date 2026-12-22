import { describe, expect, it } from "bun:test";
import type { SelkiesSample } from "../../../src/features/session/selkiesBridge";
import { createHealthWindow } from "../../../src/features/session/streamHealth";

const sample = (
  at: number,
  patch: Partial<SelkiesSample> = {},
): SelkiesSample => ({
  at,
  fps: 60,
  encodedFps: 60,
  mbps: 18,
  rttMs: 12,
  decodeMs: 3,
  jitterMs: 4,
  lossPercent: 0,
  framesDropped: 100,
  gpuPercent: 40,
  cpuPercent: 30,
  codec: "H264",
  resolution: "1920x1080",
  ...patch,
});

describe("health window", () => {
  it("averages the last five seconds", () => {
    const health = createHealthWindow();
    expect(health.recent(0)).toBeNull();
    health.add(0, sample(1, { lossPercent: 50 }));
    for (let s = 1; s <= 5; s++)
      health.add(
        s * 1_000,
        sample(s + 1, { lossPercent: s === 5 ? 20 : 0, rttMs: 10 * s }),
      );
    // Выборка в 0 с уже за окном.
    expect(health.recent(5_000)).toMatchObject({ lossPercent: 4, rttMs: 30 });
  });

  it("turns the dropped frames counter into a rate", () => {
    const health = createHealthWindow();
    health.add(1_000, sample(1, { framesDropped: 100 }));
    health.add(3_000, sample(2, { framesDropped: 124 }));
    expect(health.recent(3_000)?.framesDropped).toBe(12);
    // Счётчик начался заново (Selkies переподключился).
    health.add(4_000, sample(3, { framesDropped: 0 }));
    expect(health.recent(4_000)?.framesDropped).toBe(0);
  });

  it("ignores a repeated sample: Selkies stopped updating it", () => {
    const health = createHealthWindow();
    health.add(1_000, sample(7));
    for (let s = 2; s <= 9; s++) health.add(s * 1_000, sample(7));
    expect(health.recent(9_000)).toBeNull();
  });

  it("skips missing and broken values", () => {
    const health = createHealthWindow();
    health.add(1_000, sample(1, { rttMs: null, mbps: Number.NaN }));
    health.add(2_000, sample(2, { rttMs: 20, mbps: -1 }));
    expect(health.recent(2_000)).toMatchObject({ rttMs: 20, mbps: null });
  });
});
