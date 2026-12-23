// Раскладка живой части: сервер слева от ноутбука, на узкой сцене — над ним.

export type Point = readonly [number, number];
/** Кубическая кривая Безье. */
export type Path = readonly [Point, Point, Point, Point];
export type Rect = { x: number; y: number; w: number; h: number };
/** Сервер в изометрии: центр и масштаб. */
export type ServerBox = { x: number; y: number; s: number };

export type SceneLayout = {
  width: number;
  height: number;
  /** Низ блока надписей: сцена рисуется под ним. */
  top: number;
  narrow: boolean;
  laptop: Rect;
  server: ServerBox;
  /** Кадры: от видеокарты к экрану. */
  outPath: Path;
  /** Нажатия: от клавиш к серверу. */
  backPath: Path;
  keys: Rect;
  hud: Point;
  /** `undefined` — подписи некуда встать без наложения. */
  framesLabel: Point | undefined;
  inputLabel: Point | undefined;
};

/** Поле вокруг экрана внутри корпуса ноутбука. */
export const BEZEL = 9;
/** Клавиатура ноутбука выступает за корпус на столько с каждой стороны. */
export const LAPTOP_BASE = { overhang: 22, height: 12 };
const NARROW = 640;
const CONTENT = 1184;
const KEYS_GAP = 34;
const KEY_SIZE = 46;
/** Высота полосы клавиш под ноутбуком вместе с отступами. */
const KEYS_BAND = KEYS_GAP + KEY_SIZE + 20;

/** Границы сервера: ширина и высота изометрической стопки в долях масштаба. */
export const serverBounds = ({ x, y, s }: ServerBox): Rect => ({
  x: x - 1.2 * s,
  y: y - 1.32 * s,
  w: 2.4 * s,
  h: 2.6 * s,
});

export const sceneLayout = ({
  width,
  height,
  top,
}: {
  width: number;
  height: number;
  top: number;
}): SceneLayout => {
  const narrow = width < NARROW;
  const gutter = Math.max(
    Math.min(28, Math.max(16, width * 0.03)),
    (width - CONTENT) / 2,
  );
  const inner = width - gutter * 2;
  const free = Math.max(0, height - top - 16);

  let w: number;
  let h: number;
  let x: number;
  let y: number;
  let server: ServerBox;
  if (narrow) {
    const wanted = inner * 0.2 * 3.1 + inner * 0.5625 + KEYS_BAND;
    const k = Math.min(
      1,
      Math.max(0.3, (free - KEYS_BAND) / (wanted - KEYS_BAND)),
    );
    const s = inner * 0.2 * k;
    w = inner * k;
    h = w * 0.5625;
    x = (width - w) / 2;
    const start = top + Math.max(0, (free - (s * 3.1 + h + KEYS_BAND)) / 2);
    y = start + s * 3.1;
    server = { x: x + w * 0.36, y: start + s * 1.8, s };
  } else {
    w = Math.min(
      780,
      inner * 0.61,
      Math.max(200, ((free - KEYS_BAND) * 16) / 9),
    );
    h = w * 0.5625;
    const s = Math.min(138, (inner - w) / 3.05, free / 2.8);
    // Свободное место на широкой, но низкой сцене делим по краям, а не копим слева.
    const group = s * 2.95 + w + LAPTOP_BASE.overhang;
    x =
      width -
      gutter -
      LAPTOP_BASE.overhang -
      w -
      Math.max(0, inner - group) / 2;
    y = top + Math.max(8, (free - h - KEYS_BAND) / 2);
    server = {
      x: Math.max(gutter + s * 1.2, x - s * 1.75),
      y: Math.max(
        top + s * 1.34,
        Math.min(y + h * 0.62, height - 16 - s * 1.3),
      ),
      s,
    };
  }

  const { x: sx, y: sy, s } = server;
  const gpu: Point = [sx, sy - s * 0.72];
  const keysY = y + h + KEYS_GAP + KEY_SIZE / 2;
  const labelFits = !narrow && x - sx - s * 1.28 >= 112;
  return {
    width,
    height,
    top,
    narrow,
    laptop: { x, y, w, h },
    server,
    outPath: narrow
      ? [
          gpu,
          [x + w * 0.75, sy - s * 2.1],
          [x + w * 0.98, y - s * 0.9],
          [x + w * 0.62, y + h * 0.3],
        ]
      : [
          gpu,
          [sx + s * 0.15, sy - s * 2.15],
          [x - s, y + h * 0.02],
          [x + w * 0.16, y + h * 0.46],
        ],
    backPath: narrow
      ? [
          [x + w / 2 - 110, keysY],
          [x - 10, keysY],
          [x, y - 10],
          [sx - s * 0.75, sy + s * 0.5],
        ]
      : [
          [x + w / 2 - 152, keysY],
          [x - 60, keysY + 22],
          [sx + s * 1.3, keysY + 10],
          [sx + s * 0.35, sy + s * 0.72],
        ],
    keys: { x, y: y + h + KEYS_GAP, w, h: KEY_SIZE },
    hud: [x + BEZEL + 11, y + BEZEL + 11],
    framesLabel: labelFits
      ? [Math.min(sx + s * 1.28, x - 122), sy - s * 0.12]
      : undefined,
    inputLabel: narrow
      ? undefined
      : [sx + s * 0.95, Math.min(height - 24, keysY + 30)],
  };
};

export const pointOn = (path: Path, u: number): Point => {
  const v = 1 - u;
  const k = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u] as const;
  const at = (i: 0 | 1) =>
    k[0] * path[0][i] +
    k[1] * path[1][i] +
    k[2] * path[2][i] +
    k[3] * path[3][i];
  return [at(0), at(1)];
};
