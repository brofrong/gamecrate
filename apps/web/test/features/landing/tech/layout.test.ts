import { describe, expect, it } from "bun:test";
import {
  LAPTOP_BASE,
  pointOn,
  type Rect,
  sceneLayout,
  serverBounds,
} from "../../../../src/features/landing/tech/layout";

const SIZES = [
  { width: 1920, height: 1080, top: 190 },
  { width: 1440, height: 900, top: 180 },
  { width: 1280, height: 680, top: 180 },
  { width: 1024, height: 600, top: 180 },
  { width: 1024, height: 1366, top: 210 },
  { width: 820, height: 1180, top: 210 },
  { width: 768, height: 1024, top: 190 },
  { width: 640, height: 720, top: 190 },
  { width: 390, height: 844, top: 220 },
  { width: 375, height: 640, top: 220 },
  { width: 320, height: 568, top: 230 },
];
const hit = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const round = (r: Rect) => ({
  x: Math.round(r.x),
  y: Math.round(r.y),
  w: Math.round(r.w),
  h: Math.round(r.h),
});

describe("раскладка живой части", () => {
  for (const size of SIZES) {
    const name = `${size.width}×${size.height}`;
    const l = sceneLayout(size);

    it(`${name}: всё внутри сцены и под надписью`, () => {
      const base = {
        x: l.laptop.x - LAPTOP_BASE.overhang,
        y: l.laptop.y,
        w: l.laptop.w + LAPTOP_BASE.overhang * 2,
        h: l.laptop.h + LAPTOP_BASE.height,
      };
      // На узкой сцене клавиатура ноутбука намеренно уходит за поля до края экрана.
      const boxes = l.narrow
        ? [l.laptop, serverBounds(l.server), l.keys]
        : [base, serverBounds(l.server), l.keys];
      for (const box of boxes.map(round)) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(size.width);
        expect(box.y).toBeGreaterThanOrEqual(size.top - 1);
        expect(box.y + box.h).toBeLessThanOrEqual(size.height);
      }
    });

    it(`${name}: сервер не заходит на ноутбук`, () => {
      const s = serverBounds(l.server);
      expect(hit({ ...s, h: s.h - 1, w: s.w - 1 }, l.laptop)).toBe(false);
    });
  }

  it("на широкой сцене ноутбук крупный", () => {
    expect(
      sceneLayout({ width: 1440, height: 900, top: 180 }).laptop.w,
    ).toBeGreaterThan(650);
  });

  it("путь начинается и кончается в своих точках", () => {
    const { outPath } = sceneLayout({ width: 1440, height: 900, top: 180 });
    expect(pointOn(outPath, 0)).toEqual(outPath[0]);
    expect(pointOn(outPath, 1)).toEqual(outPath[3]);
  });
});
