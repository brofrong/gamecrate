import { describe, expect, it } from "bun:test";
import {
  centerPx,
  type ControlId,
  controls,
  defaultLayout,
  moveTo,
  parseLayout,
  resize,
  setOff,
  setOpacity,
  unitPx,
} from "../../../src/features/gamepad/layout";

const phone = { width: 844, height: 390 };

describe("раскладка экранного геймпада", () => {
  it("заводская: места прототипа, все кнопки на месте, видимость 70 %", () => {
    expect(defaultLayout.opacity).toBe(70);
    expect(controls.map((c) => c.id).sort()).toEqual(
      (Object.keys(defaultLayout.controls) as ControlId[]).sort(),
    );
    const a = centerPx(defaultLayout.controls.A, phone);
    expect(a.left).toBeCloseTo(844 - 25 * 3.9);
    expect(a.top).toBeCloseTo(0.73 * 390);
    const lt = centerPx(defaultLayout.controls.LT, phone);
    expect(lt.left).toBeCloseTo(17 * 3.9);
    expect(lt.top).toBeCloseTo(12 * 3.9);
  });

  it("на экране 16:9 заводские кнопки не накладываются", () => {
    const stage = { width: 640, height: 360 };
    const unit = unitPx(stage);
    const boxes = controls.map((spec) => ({
      ...spec,
      ...centerPx(defaultLayout.controls[spec.id], stage),
    }));
    const overlaps = boxes.flatMap((a, i) =>
      boxes.slice(i + 1).flatMap((b) => {
        const dx = Math.abs(a.left - b.left) / unit;
        const dy = Math.abs(a.top - b.top) / unit;
        // Круглые сравниваем по расстоянию между центрами, остальные — по сторонам.
        const apart =
          a.shape !== "pill" && b.shape !== "pill"
            ? Math.hypot(dx, dy) >= (a.w + b.w) / 2
            : dx >= (a.w + b.w) / 2 || dy >= (a.h + b.h) / 2;
        return apart ? [] : [`${a.id}-${b.id}`];
      }),
    );
    expect(overlaps).toEqual([]);
  });

  it("единица — сотая высоты, на планшете не больше 4,8 px", () => {
    expect(unitPx(phone)).toBeCloseTo(3.9);
    expect(unitPx({ width: 1024, height: 768 })).toBe(4.8);
  });

  it("перенос: ближний край, центр внутри сцены, кнопка сверху остальных", () => {
    const moved = moveTo(defaultLayout, "A", { left: 100, top: 50 }, phone);
    expect(moved.controls.A).toMatchObject({ right: false, bottom: false });
    expect(centerPx(moved.controls.A, phone)).toEqual({ left: 100, top: 50 });
    expect(moved.order.at(-1)).toBe("A");
    expect(moved.order).toHaveLength(controls.length);
    expect(defaultLayout.controls.A.right).toBe(true);

    const out = moveTo(defaultLayout, "A", { left: 9_000, top: -50 }, phone);
    expect(centerPx(out.controls.A, phone)).toEqual({ left: 844, top: 0 });
  });

  it("кнопка с большого экрана на маленьком остаётся внутри", () => {
    const wide = { width: 1366, height: 480 };
    const layout = moveTo(defaultLayout, "X", { left: 680, top: 230 }, wide);
    const { left, top } = centerPx(layout.controls.X, {
      width: 300,
      height: 280,
    });
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left).toBeLessThanOrEqual(300);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top).toBeLessThanOrEqual(280);
  });

  it("размер 60–170 %, видимость 20–100 %, убрать и вернуть", () => {
    expect(resize(defaultLayout, "A", 10).controls.A.scale).toBe(0.6);
    expect(resize(defaultLayout, "A", 150).controls.A.scale).toBe(1.5);
    expect(resize(defaultLayout, "A", 300).controls.A.scale).toBe(1.7);
    expect(setOpacity(defaultLayout, 5).opacity).toBe(20);
    expect(setOpacity(defaultLayout, 500).opacity).toBe(100);
    const off = setOff(defaultLayout, "L3", true);
    expect(off.controls.L3.off).toBe(true);
    expect(setOff(off, "L3", false).controls.L3.off).toBe(false);
  });

  it("запись разбирается туда и обратно", () => {
    const saved = resize(
      moveTo(defaultLayout, "B", { left: 300, top: 200 }, phone),
      "B",
      120,
    );
    expect(parseLayout(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });

  it("мусор — null; незнакомая кнопка отброшена, недостающая и битая — заводские", () => {
    for (const bad of [null, 5, "x", [], {}, { controls: 1 }])
      expect(parseLayout(bad)).toBeNull();
    const { LT: _, ...rest } = defaultLayout.controls;
    const parsed = parseLayout({
      opacity: "много",
      order: ["GUIDE", "A", "A"],
      controls: {
        ...rest,
        A: { ...rest.A, x: 40 },
        B: { x: Number.NaN, y: "1" },
        GUIDE: rest.A,
      },
    });
    expect(parsed?.opacity).toBe(70);
    expect(parsed?.controls.A.x).toBe(40);
    expect(parsed?.controls.B).toEqual(defaultLayout.controls.B);
    expect(parsed?.controls.LT).toEqual(defaultLayout.controls.LT);
    expect(Object.keys(parsed?.controls ?? {})).not.toContain("GUIDE");
    expect([...(parsed?.order ?? [])].sort()).toEqual(
      [...defaultLayout.order].sort(),
    );
    expect(parsed?.order.at(-1)).toBe("A");
  });
});
