// Место кнопки — отступ её центра от ближних краёв в `u` (сотая высоты сцены): одна раскладка
// подходит телефонам разной длины, а большие пальцы находят кнопки там же, у краёв.

export type ControlId =
  | "LT"
  | "LB"
  | "RT"
  | "RB"
  | "LS"
  | "DP"
  | "RS"
  | "A"
  | "B"
  | "X"
  | "Y"
  | "L3"
  | "R3"
  | "VIEW"
  | "MENU";

export type ControlSpec = {
  readonly id: ControlId;
  /** Надпись на кнопке. */
  readonly name: string;
  /** Для чтения с экрана и строки «Вернуть». */
  readonly label: string;
  readonly kind: "button" | "stick" | "dpad";
  readonly shape: "round" | "pill" | "small";
  /** Размер при 100 %, `u`. */
  readonly w: number;
  readonly h: number;
  /** Номер в стандартной раскладке Gamepad API. */
  readonly button?: number;
  readonly color?: string;
};

export type Placement = {
  readonly x: number;
  readonly y: number;
  /** Отступ `x` — от правого края. */
  readonly right: boolean;
  /** Отступ `y` — от нижнего края. */
  readonly bottom: boolean;
  readonly scale: number;
  readonly off: boolean;
};

export type Layout = {
  /** Проценты. */
  readonly opacity: number;
  /** Последняя — поверх остальных. */
  readonly order: ReadonlyArray<ControlId>;
  readonly controls: Readonly<Record<ControlId, Placement>>;
};

export type Stage = { readonly width: number; readonly height: number };
export type Point = { readonly left: number; readonly top: number };

export const SCALE_PERCENT = { min: 60, max: 170, step: 5 } as const;
export const OPACITY_PERCENT = { min: 20, max: 100, step: 5 } as const;

/** Потолок `u`: на планшете кнопки не вырастают в ладонь. */
export const MAX_UNIT_PX = 4.8;

const pill = { kind: "button", shape: "pill", w: 22, h: 13 } as const;
const round = { kind: "button", shape: "round", w: 15, h: 15 } as const;
const small = { kind: "button", shape: "small", w: 11, h: 11 } as const;
const flat = { kind: "button", shape: "pill", w: 12, h: 9 } as const;

export const controls: ReadonlyArray<ControlSpec> = [
  { id: "LT", name: "LT", label: "LT", button: 6, ...pill },
  { id: "LB", name: "LB", label: "LB", button: 4, ...pill, h: 12 },
  { id: "RT", name: "RT", label: "RT", button: 7, ...pill },
  { id: "RB", name: "RB", label: "RB", button: 5, ...pill, h: 12 },
  {
    id: "LS",
    name: "",
    label: "Левый стик",
    kind: "stick",
    shape: "round",
    w: 34,
    h: 34,
  },
  {
    id: "DP",
    name: "",
    label: "Крестовина",
    kind: "dpad",
    shape: "round",
    w: 30,
    h: 30,
  },
  {
    id: "RS",
    name: "",
    label: "Правый стик",
    kind: "stick",
    shape: "round",
    w: 30,
    h: 30,
  },
  { id: "A", name: "A", label: "A", button: 0, color: "#7ee787", ...round },
  { id: "B", name: "B", label: "B", button: 1, color: "#ff8095", ...round },
  { id: "X", name: "X", label: "X", button: 2, color: "#7cc7ff", ...round },
  { id: "Y", name: "Y", label: "Y", button: 3, color: "#ffd166", ...round },
  { id: "L3", name: "L3", label: "L3", button: 10, ...small },
  { id: "R3", name: "R3", label: "R3", button: 11, ...small },
  { id: "VIEW", name: "", label: "Вид", button: 8, ...flat },
  { id: "MENU", name: "", label: "Пауза", button: 9, ...flat },
];

const at = (x: number, y: number, edges = ""): Placement => ({
  x,
  y,
  right: edges.includes("r"),
  bottom: edges.includes("b"),
  scale: 1,
  off: false,
});

export const defaultLayout: Layout = {
  opacity: 70,
  order: controls.map((control) => control.id),
  controls: {
    LT: at(17, 12),
    LB: at(17, 28),
    RT: at(17, 27, "r"),
    RB: at(42, 27, "r"),
    LS: at(26, 43, "b"),
    DP: at(58, 18, "b"),
    RS: at(60, 20, "rb"),
    A: at(25, 27, "rb"),
    B: at(11, 41, "rb"),
    X: at(39, 41, "rb"),
    Y: at(25, 55, "rb"),
    L3: at(10, 12, "b"),
    R3: at(10, 12, "rb"),
    VIEW: at(80, 9, "b"),
    MENU: at(82, 9, "rb"),
  },
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export const unitPx = (stage: Stage): number =>
  Math.min(stage.height / 100, MAX_UNIT_PX);

/** Всегда внутри сцены: раскладку могли настроить на экране больше этого. */
export function centerPx(placement: Placement, stage: Stage): Point {
  const unit = unitPx(stage);
  const x = clamp(placement.x * unit, 0, stage.width);
  const y = clamp(placement.y * unit, 0, stage.height);
  return {
    left: placement.right ? stage.width - x : x,
    top: placement.bottom ? stage.height - y : y,
  };
}

const patch = (
  layout: Layout,
  id: ControlId,
  change: Partial<Placement>,
): Layout => ({
  ...layout,
  controls: {
    ...layout.controls,
    [id]: { ...layout.controls[id], ...change },
  },
});

const onTop = (
  order: ReadonlyArray<ControlId>,
  id: ControlId,
): ReadonlyArray<ControlId> => [...order.filter((other) => other !== id), id];

export function moveTo(
  layout: Layout,
  id: ControlId,
  point: Point,
  stage: Stage,
): Layout {
  const unit = unitPx(stage);
  const left = clamp(point.left, 0, stage.width);
  const top = clamp(point.top, 0, stage.height);
  const right = left > stage.width / 2;
  const bottom = top > stage.height / 2;
  return {
    ...patch(layout, id, {
      right,
      bottom,
      x: (right ? stage.width - left : left) / unit,
      y: (bottom ? stage.height - top : top) / unit,
    }),
    order: onTop(layout.order, id),
  };
}

const clampScale = (scale: number) =>
  clamp(scale, SCALE_PERCENT.min / 100, SCALE_PERCENT.max / 100);

const clampOpacity = (percent: number) =>
  clamp(percent, OPACITY_PERCENT.min, OPACITY_PERCENT.max);

export const resize = (
  layout: Layout,
  id: ControlId,
  percent: number,
): Layout => patch(layout, id, { scale: clampScale(percent / 100) });

export const setOff = (
  layout: Layout,
  id: ControlId,
  off: boolean,
): Layout => ({
  ...patch(layout, id, { off }),
  order: onTop(layout.order, id),
});

export const setOpacity = (layout: Layout, percent: number): Layout => ({
  ...layout,
  opacity: clampOpacity(percent),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isDistance = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const parsePlacement = (value: unknown, fallback: Placement): Placement => {
  if (!isRecord(value)) return fallback;
  const { x, y, right, bottom, scale, off } = value;
  if (!isDistance(x) || !isDistance(y) || !isDistance(scale)) return fallback;
  return {
    x,
    y,
    right: right === true,
    bottom: bottom === true,
    scale: clampScale(scale),
    off: off === true,
  };
};

/** Запись могла сделать другая версия сайта: незнакомое отбрасываем, недостающее — заводское. */
export function parseLayout(value: unknown): Layout | null {
  if (!isRecord(value) || !isRecord(value["controls"])) return null;
  const saved = value["controls"];
  const { opacity } = value;
  const order = Array.isArray(value["order"]) ? value["order"] : [];
  const parsed = Object.fromEntries(
    controls.map(({ id }) => [
      id,
      parsePlacement(saved[id], defaultLayout.controls[id]),
    ]),
  ) as Record<ControlId, Placement>;
  return {
    opacity:
      typeof opacity === "number" && Number.isFinite(opacity)
        ? clampOpacity(opacity)
        : defaultLayout.opacity,
    order: [...defaultLayout.order].sort(
      (a, b) => order.lastIndexOf(a) - order.lastIndexOf(b),
    ),
    controls: parsed,
  };
}
