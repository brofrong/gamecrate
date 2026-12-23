// GC-куб знака, повёрнутый вокруг вертикальной оси. Граней четыре, а не две: сзади стоят те же
// G и C, поэтому в обороте куб не бывает пустым. Поворот 0 совпадает с `logoFrame(1)`.
import { type Matrix, onFace, type Point } from "./logo-geometry";

export type CubeFace = {
  readonly transform: Matrix;
  readonly visible: boolean;
};
export type CubeEdge = {
  readonly points: ReadonlyArray<Point>;
  readonly opacity: number;
};
export type CubeFrame = {
  /** Грани по кругу: G, C, G, C. */
  readonly faces: ReadonlyArray<CubeFace>;
  /** Стороны крышки; рисуются только дальние — вместе они и есть «крыша» знака. */
  readonly edges: ReadonlyArray<CubeEdge>;
};

const CENTER: Point = [100, 60];
const EDGE = 100;
/** Изометрия: горизонтальное направление φ на экране — (cos φ · KX, sin φ · KY). */
const KX = Math.sqrt(1.5);
const KY = Math.SQRT1_2;
/** Толщина стороны крышки вдоль соседней стороны. */
const BAND = 22.8;
/** Половина шва между сторонами крышки. */
const SEAM = 2.9;

const direction = (degrees: number): Point => {
  const a = (degrees * Math.PI) / 180;
  return [Math.cos(a) * KX, Math.sin(a) * KY];
};
const along = (p: Point, d: Point, k: number): Point => [
  p[0] + d[0] * k,
  p[1] + d[1] * k,
];
const smooth = (v: number): number => {
  const x = Math.max(0, Math.min(1, v));
  return x * x * (3 - 2 * x);
};

export const cubeFrame = (yaw: number): CubeFrame => {
  const sides = [0, 1, 2, 3].map((i) => {
    const angle = 45 - 90 * i + yaw;
    const dir = direction(angle);
    const start = along(
      CENTER,
      direction(180 - 90 * i + yaw),
      EDGE * Math.SQRT1_2,
    );
    // Ближняя сторона крышки прозрачна, дальняя видна; переход — пока сторона смотрит вбок.
    const back = smooth(-dir[0] / (KX * 0.6));
    return { dir, start, back };
  });
  const side = (i: number) => sides[(i + 4) % 4] as (typeof sides)[number];

  return {
    faces: sides.map(({ dir, start }) => ({
      transform: onFace([dir[0], dir[1], 0, 1, start[0], start[1]] as Matrix),
      visible: dir[0] > 0.001,
    })),
    edges: sides.map(({ dir, start, back }, i) => {
      const prev = side(i - 1);
      const next = side(i + 1);
      const end = next.start;
      const inward: Point = [-dir[0], -dir[1]];
      const toPrev: Point = [-prev.dir[0], -prev.dir[1]];
      // У видимого соседа угол срезан под 45° со швом, у невидимого полоса идёт до края.
      const startCut = prev.back;
      const endCut = next.back;
      const innerStart = along(start, toPrev, BAND);
      const innerEnd = along(end, next.dir, BAND);
      return {
        opacity: back,
        points: [
          along(start, dir, SEAM * startCut),
          along(end, inward, SEAM * endCut),
          along(innerEnd, inward, 1 + (BAND + SEAM - 1) * endCut),
          along(innerStart, dir, 1 + (BAND + SEAM - 1) * startCut),
        ],
      };
    }),
  };
};
