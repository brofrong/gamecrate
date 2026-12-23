// Анимации знака — чистые функции «время 0..1 → поза». Каждая начинается и кончается в `REST`,
// поэтому после неё знак неотличим от обычного `Logo`, а ховер можно складывать с любой из них.

export type PartPose = {
  readonly x: number;
  readonly y: number;
  readonly rotate: number;
  readonly opacity: number;
};
export type Pixel = {
  readonly x: number;
  readonly y: number;
  readonly opacity: number;
};
export type LogoPose = {
  /** Поворот вокруг вертикальной оси, градусы. */
  readonly yaw: number;
  readonly y: number;
  /** Сплющивание к основанию: 0 — нет. */
  readonly squash: number;
  readonly tilt: number;
  readonly roof: PartPose;
  readonly g: PartPose;
  readonly c: PartPose;
  /** Свет из-под крышки, 0..1. */
  readonly glow: number;
  /** Белая вспышка по силуэту, 0..1. */
  readonly flash: number;
  /** Расхождение голубой и розовой копий. */
  readonly split: number;
  readonly pixels: ReadonlyArray<Pixel>;
};

const PART: PartPose = { x: 0, y: 0, rotate: 0, opacity: 1 };
export const REST: LogoPose = {
  yaw: 0,
  y: 0,
  squash: 0,
  tilt: 0,
  roof: PART,
  g: PART,
  c: PART,
  glow: 0,
  flash: 0,
  split: 0,
  pixels: [],
};

type Ease = (p: number) => number;
const linear: Ease = (p) => p;
const inQuad: Ease = (p) => p * p;
const outQuad: Ease = (p) => 1 - (1 - p) ** 2;
const outCubic: Ease = (p) => 1 - (1 - p) ** 3;
const inOut: Ease = (p) =>
  p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
/** Держит прошлое значение до ключа. */
const hold: Ease = (p) => (p < 1 ? 0 : 1);

/** Ключ: время, значение и кривая подхода к нему. */
type Key = readonly [time: number, value: number, ease?: Ease];

const track = (t: number, keys: ReadonlyArray<Key>): number => {
  let [prevTime, prevValue] = keys[0] as Key;
  for (const [time, value, ease = linear] of keys) {
    if (t < time) {
      const p = (t - prevTime) / (time - prevTime);
      return prevValue + (value - prevValue) * ease(Math.max(0, p));
    }
    prevTime = time;
    prevValue = value;
  }
  return prevValue;
};

/** Присел, крутанулся на 360° в прыжке, приземлился. */
const spin = (t: number): LogoPose => ({
  ...REST,
  yaw: track(t, [
    [0, 0],
    [0.18, -22, outQuad],
    [0.82, 372, inOut],
    [1, 360, inOut],
  ]),
  y: track(t, [
    [0.18, 0],
    [0.45, -26, outQuad],
    [0.72, 0, inQuad],
  ]),
  squash: track(t, [
    [0, 0],
    [0.18, 0.1, outQuad],
    [0.3, -0.05, outQuad],
    [0.72, 0],
    [0.79, 0.12, outQuad],
    [0.94, 0, inOut],
  ]),
  roof: {
    ...PART,
    y: track(t, [
      [0.2, 0],
      [0.5, -20, outQuad],
      [0.76, 0, inQuad],
    ]),
  },
});

/** Разлёт пикселей: скорость по x, высота подъёма, задержка. */
const BURST: ReadonlyArray<readonly [number, number, number]> = [
  [-96, 78, 0],
  [-62, 112, 0.05],
  [-30, 92, 0.02],
  [-8, 128, 0.07],
  [22, 104, 0],
  [48, 124, 0.06],
  [76, 86, 0.03],
  [104, 98, 0.08],
];

/** Внутри что-то возится, крышку срывает, вылетают пиксели, крышка хлопает обратно. */
const unbox = (t: number): LogoPose => ({
  ...REST,
  tilt: track(t, [
    [0, 0],
    [0.05, -4],
    [0.1, 4],
    [0.15, -5],
    [0.2, 5],
    [0.25, 0],
    [0.29, -7],
    [0.33, 7],
    [0.37, 0],
  ]),
  squash: track(t, [
    [0.33, 0],
    [0.4, 0.13, outQuad],
    [0.46, -0.06, outQuad],
    [0.55, 0, inOut],
    [0.8, 0],
    [0.84, 0.12, outQuad],
    [0.95, 0, inOut],
  ]),
  roof: {
    ...PART,
    x: track(t, [
      [0.4, 0],
      [0.58, 14, outQuad],
      [0.8, 0, inQuad],
    ]),
    y: track(t, [
      [0.4, 0],
      [0.58, -78, outCubic],
      [0.64, -78],
      [0.8, 0, inQuad],
      [0.86, -9, outQuad],
      [0.92, 0, inQuad],
    ]),
    rotate: track(t, [
      [0.4, 0],
      [0.58, 24, outQuad],
      [0.8, 0, inOut],
    ]),
  },
  glow: track(t, [
    [0.2, 0],
    [0.4, 0.5],
    [0.46, 1],
    [0.68, 0.9],
    [0.8, 0],
  ]),
  pixels: BURST.flatMap(([speed, height, delay]) => {
    const p = (t - 0.41 - delay) / 0.44;
    if (p <= 0 || p >= 1) return [];
    return {
      x: 100 + speed * outQuad(p),
      y: 62 - height * 4 * p * (1 - p) + 24 * p * p,
      opacity: 1 - p ** 3,
    };
  }),
});

/** Деталь падает сверху в `start` и встаёт на место в `end`. */
const drop = (t: number, start: number, end: number, bounce = 10): PartPose => {
  if (t < 0.22)
    return {
      ...PART,
      opacity: track(t, [
        [0.2, 1],
        [0.22, 0],
      ]),
    };
  return {
    ...PART,
    y: track(t, [
      [start, -170],
      [end, 0, inQuad],
      [end + 0.05, -bounce, outQuad],
      [end + 0.1, 0, inQuad],
    ]),
    opacity: track(t, [
      [start, 0],
      [start + 0.08, 1],
    ]),
  };
};

/** Собранный куб мигает, как линия в тетрисе, исчезает и складывается заново. */
const stack = (t: number): LogoPose => ({
  ...REST,
  g: drop(t, 0.27, 0.43),
  c: drop(t, 0.42, 0.58),
  // Без отскока: вспышка рисуется по собранному силуэту и разошлась бы с крышкой.
  roof: drop(t, 0.57, 0.73, 0),
  squash: track(t, [
    [0.73, 0],
    [0.77, 0.11, outQuad],
    [0.88, 0, inOut],
  ]),
  flash: track(t, [
    [0, 0],
    [0.04, 0.9],
    [0.09, 0],
    [0.13, 0.9],
    [0.22, 0],
    [0.73, 0],
    [0.76, 0.7],
    [0.95, 0],
  ]),
});

/** Кадры сбоя: расхождение копий, сдвиг крышки, G и C. */
const GLITCH: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, 0, 0],
  [12, 16, -8, 0],
  [20, -14, 0, 18],
  [8, 0, 10, -6],
  [0, 0, 0, 0],
  [0, 0, 0, 0],
  [16, -22, 12, 8],
  [24, 10, -20, 16],
  [14, 24, 8, -14],
  [6, 0, -6, 0],
  [0, 0, 0, 0],
  [10, 0, 14, 14],
  [0, 0, 0, 0],
];

const glitch = (t: number): LogoPose => {
  const step = Math.min(GLITCH.length - 1, Math.floor(t * GLITCH.length));
  const [split, roof, g, c] = GLITCH[step] as (typeof GLITCH)[number];
  return {
    ...REST,
    split,
    roof: { ...PART, x: roof },
    g: { ...PART, x: g },
    c: { ...PART, x: c },
  };
};

/** Лампа: гаснет вместе со всеми и с миганием загорается в `on`. */
const lamp = (t: number, on: number): PartPose => ({
  ...PART,
  opacity: track(t, [
    [0, 1],
    [0.08, 0.12],
    [on, 1, hold],
    [on + 0.03, 0.2, hold],
    [on + 0.07, 0.9, hold],
    [on + 0.09, 0.35, hold],
    [on + 0.13, 1, hold],
  ]),
});

/** Вывеска выключилась и зажигается по частям. */
const neon = (t: number): LogoPose => ({
  ...REST,
  g: lamp(t, 0.24),
  c: lamp(t, 0.4),
  roof: lamp(t, 0.56),
  flash: track(t, [
    [0.69, 0],
    [0.72, 0.75],
    [1, 0, outQuad],
  ]),
});

export type IdleId = "spin" | "unbox" | "stack" | "glitch" | "neon";
export const IDLE: Readonly<
  Record<
    IdleId,
    { readonly duration: number; readonly pose: (t: number) => LogoPose }
  >
> = {
  spin: { duration: 1500, pose: spin },
  unbox: { duration: 2200, pose: unbox },
  stack: { duration: 1900, pose: stack },
  glitch: { duration: 900, pose: glitch },
  neon: { duration: 1900, pose: neon },
};
export const IDLE_IDS = Object.keys(IDLE) as ReadonlyArray<IdleId>;

const addPart = (a: PartPose, x: number, y: number, rotate = 0): PartPose => ({
  ...a,
  x: a.x + x,
  y: a.y + y,
  rotate: a.rotate + rotate,
});

/** Пиксели, всплывающие из открытой коробки: x и сдвиг фазы. */
const EMBERS: ReadonlyArray<readonly [number, number]> = [
  [74, 0],
  [122, 0.37],
  [98, 0.7],
];

/**
 * Ховер поверх любой позы: крышка приподнята, изнутри свет и пиксели. `amount` — 0..1
 * (пружина может перелететь), `seconds` — время для покачивания.
 */
export const withHover = (
  pose: LogoPose,
  amount: number,
  seconds: number,
): LogoPose => {
  const visible = Math.max(0, Math.min(1, amount));
  if (amount === 0) return pose;
  return {
    ...pose,
    roof: addPart(
      pose.roof,
      0,
      amount * (-34 + 4 * Math.sin(seconds * 3.2)),
      amount * 5 * Math.sin(seconds * 2.1),
    ),
    g: addPart(pose.g, -8 * amount, 4 * amount),
    c: addPart(pose.c, 8 * amount, 4 * amount),
    glow: Math.max(pose.glow, visible),
    pixels: [
      ...pose.pixels,
      ...EMBERS.map(([x, phase]) => {
        const p = (seconds * 0.75 + phase) % 1;
        return {
          x: x + 7 * Math.sin((p + phase) * 6),
          y: 62 - 84 * p,
          opacity: visible * Math.sin(Math.PI * p),
        };
      }),
    ],
  };
};
export const MAX_PIXELS = BURST.length + EMBERS.length;

/** Колода без повторов подряд: прежде чем повториться, проигрываются все пять. */
export const idleDeck = (random: () => number = Math.random) => {
  let deck: IdleId[] = [];
  let last: IdleId | undefined;
  return (): IdleId => {
    if (deck.length === 0) deck = [...IDLE_IDS];
    const choices = deck.filter((id) => id !== last);
    const next = choices[Math.floor(random() * choices.length)] as IdleId;
    deck = deck.filter((id) => id !== next);
    last = next;
    return next;
  };
};
