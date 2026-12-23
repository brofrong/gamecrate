import { describe, expect, it } from "bun:test";
import {
  scenePhase,
  trackProgress,
} from "../../../../src/features/landing/tech/timeline";

describe("фазы сцены", () => {
  it("начинается с видеокарты и первой надписи", () => {
    const f = scenePhase(0);
    expect(f.card).toBe(1);
    expect(f.captions).toEqual([1, 0, 0]);
    expect({ laptop: f.laptop, server: f.server, live: f.live }).toEqual({
      laptop: 0,
      server: 0,
      live: false,
    });
  });

  it("в середине кадр летит по сети", () => {
    const f = scenePhase(0.45);
    expect(f.scatter).toBe(1);
    expect(f.gather).toBe(0);
    expect(f.network).toBe(1);
    expect(f.captions).toEqual([0, 1, 0]);
  });

  it("в конце ноутбук на месте, сцена живая", () => {
    const f = scenePhase(1);
    expect([f.dock, f.server, f.controls, f.gather]).toEqual([1, 1, 1, 1]);
    expect(f.live).toBe(true);
    expect(f.captions).toEqual([0, 0, 1]);
    expect(f.steps).toEqual([1, 1, 1]);
  });

  it("нажатия включаются один раз и только ближе к концу", () => {
    const live = Array.from(
      { length: 101 },
      (_, i) => scenePhase(i / 100).live,
    );
    expect(live.indexOf(true)).toBeGreaterThan(80);
    expect(live.slice(live.indexOf(true)).every(Boolean)).toBe(true);
  });

  it("«Нажми клавишу» появляется вместе с клавишами и не поверх пояснения", () => {
    expect(scenePhase(0.7)).toMatchObject({ note: 1, controls: 0 });
    expect(scenePhase(1)).toMatchObject({ note: 0, controls: 1 });
    for (let i = 0; i <= 200; i++) {
      const f = scenePhase(i / 200);
      expect(Math.min(f.note, f.controls)).toBe(0);
    }
  });

  it("две надписи не видны одновременно", () => {
    for (let i = 0; i <= 200; i++) {
      const shown = scenePhase(i / 200).captions.filter((c) => c > 0);
      expect(shown.length).toBeLessThanOrEqual(1);
    }
  });

  it("прокрутка дорожки ограничена 0..1", () => {
    expect(trackProgress(300, 4800, 800)).toBe(0);
    expect(trackProgress(-2000, 4800, 800)).toBe(0.5);
    expect(trackProgress(-9000, 4800, 800)).toBe(1);
    // Без закрепления дорожка не выше сцены — сразу финальный кадр.
    expect(trackProgress(500, 640, 640)).toBe(1);
  });
});
