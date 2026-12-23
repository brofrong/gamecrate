import { describe, expect, it } from "bun:test";
import {
  type StageInput,
  stageGeometry,
  stageSizes,
} from "../../../../src/features/library/stage/stageGeometry";

const input = (patch: Partial<StageInput> = {}): StageInput => ({
  width: 1124,
  labelWidth: 150,
  valueWidth: 106,
  longStop: false,
  natural: 82,
  pin: 12,
  idle: 0,
  strip: 0,
  shown: 1,
  ...patch,
});

describe("stageGeometry", () => {
  it("без прокрутки — полная сцена", () => {
    const g = stageGeometry(input());
    expect(g.height).toBe(372);
    expect(g.progress).toBe(0);
    expect(g.shift).toBe(0);
  });

  it("низ сцены едет со страницей: высота убывает ровно на прокрученное", () => {
    expect(stageGeometry(input({ natural: -88 })).height).toBe(272);
    expect(stageGeometry(input({ natural: -188 })).height).toBe(172);
  });

  it("место в потоке при прокрутке не меняется", () => {
    for (const natural of [82, 0, -150, -3000])
      expect(stageGeometry(input({ natural })).slot).toBe(372);
  });

  it("ниже полосы не сжимается", () => {
    const g = stageGeometry(input({ natural: -3000 }));
    expect(g.height).toBe(76);
    expect(g.progress).toBe(1);
  });

  it("в другом разделе — сразу полоса", () => {
    const g = stageGeometry(input({ strip: 1, natural: 24 }));
    expect(g.slot).toBe(76);
    expect(g.height).toBe(76);
    expect(g.progress).toBe(1);
  });

  it("без сессии не сжимается, а уезжает", () => {
    const g = stageGeometry(input({ idle: 1, natural: -188 }));
    expect(g.height).toBe(230);
    expect(g.shift).toBe(-200);
    expect(g.progress).toBe(0);
    expect(g.items.stop.opacity).toBe(0);
  });

  it("скрытая сцена не занимает места", () => {
    const g = stageGeometry(input({ shown: 0 }));
    expect(g.slot).toBe(0);
    expect(g.height).toBe(0);
  });

  it("кнопки и название не вылезают за сцену и не наезжают друг на друга", () => {
    for (const width of [328, 358, 660, 768, 1124, 1700]) {
      const { full } = stageSizes(width);
      for (const longStop of [false, true]) {
        for (let scrolled = 0; scrolled <= full; scrolled += 20) {
          const { height, progress, items } = stageGeometry(
            input({ width, longStop, labelWidth: 210, natural: 12 - scrolled }),
          );
          const { open, stop, title } = items;
          expect(open.x + open.width).toBeLessThanOrEqual(width);
          expect(open.y + open.height).toBeLessThanOrEqual(height);
          if (stop.opacity > 0.5) {
            expect(stop.x + stop.width).toBeLessThanOrEqual(width + 0.001);
            expect(open.x + open.width).toBeLessThanOrEqual(stop.x);
          }
          if (progress === 1 && title.opacity > 0)
            expect(title.x + title.room).toBeLessThanOrEqual(
              items.value.x > title.x + 1 ? items.value.x - 106 : open.x,
            );
        }
      }
    }
  });

  it("в полосе нет места названию — его нет, а не каша поверх таймера", () => {
    const strip = { width: 700, strip: 1, natural: 24, valueWidth: 132 };
    const at = (labelWidth: number) =>
      stageGeometry(input({ ...strip, labelWidth })).items.title.opacity;
    expect(at(260)).toBe(0);
    expect(at(90)).toBe(1);
  });
});
