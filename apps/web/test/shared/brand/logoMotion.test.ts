import { describe, expect, it } from "bun:test";
import { cubeFrame } from "../../../src/shared/brand/logo-cube";
import {
  DEFAULT_METRICS,
  logoFrame,
  matrixString,
} from "../../../src/shared/brand/logo-geometry";
import {
  IDLE,
  IDLE_IDS,
  idleDeck,
  type LogoPose,
  MAX_PIXELS,
  REST,
  withHover,
} from "../../../src/shared/brand/logo-motion";

const numbers = (pose: LogoPose): number[] => [
  pose.yaw,
  pose.y,
  pose.squash,
  pose.tilt,
  pose.glow,
  pose.flash,
  pose.split,
  ...[pose.roof, pose.g, pose.c].flatMap((p) => [
    p.x,
    p.y,
    p.rotate,
    p.opacity,
  ]),
  ...pose.pixels.flatMap((p) => [p.x, p.y, p.opacity]),
];

describe("cubeFrame", () => {
  it("без поворота грани стоят там же, где буквы компактного знака", () => {
    const { faces } = cubeFrame(0);
    const mark = logoFrame(1, DEFAULT_METRICS);
    expect(faces.map((f) => f.visible)).toEqual([true, true, false, false]);
    const values = (m: string) => (m.match(/-?[\d.]+/g) ?? []).map(Number);
    for (const [face, expected] of [
      [faces[0], mark.gTransform],
      [faces[1], mark.cTransform],
    ] as const) {
      const actual = values(matrixString(face!.transform));
      values(expected).forEach((v, i) => expect(actual[i]).toBeCloseTo(v, 1));
    }
  });

  it("пол-оборота и оборот неотличимы от покоя", () => {
    const visible = (yaw: number) =>
      cubeFrame(yaw)
        .faces.filter((f) => f.visible)
        .map((f) => matrixString(f.transform))
        .toSorted();
    expect(visible(180)).toEqual(visible(0));
    expect(visible(360)).toEqual(visible(0));
  });
});

describe("анимации знака", () => {
  it.each([...IDLE_IDS])("%s начинается и кончается в покое", (id) => {
    const { pose } = IDLE[id];
    expect(numbers(pose(0))).toEqual(numbers(REST));
    // Оборот на 360° — тот же покой.
    const end = pose(1);
    expect(numbers({ ...end, yaw: end.yaw % 360 })).toEqual(numbers(REST));
  });

  it.each([...IDLE_IDS])("%s: числа конечны, пикселей хватает", (id) => {
    for (let i = 0; i <= 200; i++) {
      const pose = withHover(IDLE[id].pose(i / 200), 1, i / 60);
      expect(numbers(pose).every(Number.isFinite)).toBe(true);
      expect(pose.pixels.length).toBeLessThanOrEqual(MAX_PIXELS);
      for (const part of [pose.roof, pose.g, pose.c]) {
        expect(part.opacity).toBeGreaterThanOrEqual(0);
        expect(part.opacity).toBeLessThanOrEqual(1);
      }
    }
  });

  it("колода проигрывает все пять и не повторяет подряд", () => {
    const next = idleDeck();
    const played = Array.from({ length: 50 }, next);
    for (let i = 0; i < played.length; i += 5) {
      expect(new Set(played.slice(i, i + 5)).size).toBe(5);
    }
    played.slice(1).forEach((id, i) => expect(id).not.toBe(played[i]!));
  });
});
