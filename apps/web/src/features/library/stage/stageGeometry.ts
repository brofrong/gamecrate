// Сцена сжимается в полосу вслед за прокруткой: низ сцены едет вместе со списком, верх стоит.
// Место сцены в потоке (`slot`) при этом не меняется — иначе сжатие двигало бы сам список.

export type StageSizes = {
  readonly phone: boolean;
  /** Сцена с сессией, сцена последней игры и полоса, px. */
  readonly full: number;
  readonly idle: number;
  readonly strip: number;
};

export const stageSizes = (width: number): StageSizes =>
  width < 700
    ? { phone: true, full: 260, idle: 190, strip: 60 }
    : { phone: false, full: width < 900 ? 320 : 372, idle: 230, strip: 76 };

type Placed = { readonly x: number; readonly y: number };
type Text = Placed & { readonly scale: number; readonly opacity: number };
type Button = Placed & {
  readonly width: number;
  readonly height: number;
  readonly font: number;
  readonly opacity: number;
};
export type StageItems = {
  readonly label: Text;
  /** `room` — сколько px на экране может занять название. */
  readonly title: Text & { readonly room: number };
  /** Таймер и пояснение развёрнутой сцены. */
  readonly meta: Placed & { readonly opacity: number };
  /** Таймер полосы; `x` — правый край, на телефоне левый. */
  readonly value: Placed & { readonly opacity: number };
  readonly open: Button;
  readonly stop: Button;
};

export type StageInput = {
  readonly width: number;
  /** Ширина подписи состояния без масштаба: название в полосе встаёт сразу за ней. */
  readonly labelWidth: number;
  /** Ширина таймера полосы; 0 — показать нечего. */
  readonly valueWidth: number;
  /** «Выйти из очереди» длиннее «Завершить». */
  readonly longStop: boolean;
  /** Верх места сцены относительно экрана и отступ, на котором сцена прилипает. */
  readonly natural: number;
  readonly pin: number;
  /** Анимируемые доли: последняя игра вместо сессии, другой раздел, сцена видна. */
  readonly idle: number;
  readonly strip: number;
  readonly shown: number;
};

export type StageGeometry = {
  readonly slot: number;
  readonly height: number;
  /** Сдвиг вверх: сцена без сессии не сжимается, а уезжает со страницей. */
  readonly shift: number;
  /** 0 — сцена, 1 — полоса. */
  readonly progress: number;
  readonly items: StageItems;
};

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const mix = <T extends Record<string, number>>(a: T, b: T, t: number): T =>
  Object.fromEntries(
    Object.keys(a).map((key) => [key, lerp(a[key]!, b[key]!, t)]),
  ) as T;

function layouts(input: StageInput, sizes: StageSizes) {
  const { width, labelWidth, valueWidth, longStop } = input;
  const { full, idle, strip, phone } = sizes;
  const pad = phone ? 18 : 36;
  const fullStop = longStop ? (phone ? 150 : 190) : phone ? 116 : 136;
  const fullOpen = phone ? width - pad * 2 - 10 - fullStop : 250;
  const buttonH = phone ? 48 : 64;
  const buttonY = full - (phone ? 18 : 36) - buttonH;
  const fullFont = phone ? 15 : 19;

  const edge = phone ? 10 : 12;
  const stripH = strip - edge * 2;
  // В узком окне кнопки уступают место подписи, названию и таймеру.
  const narrow = width < 900;
  const stripStop = longStop ? (narrow ? 144 : 160) : narrow ? 104 : 124;
  const stripOpen = phone ? 116 : narrow ? 160 : 196;
  // На телефоне «Завершить» в полосе нет места: оно остаётся в развёрнутой сцене.
  const stopX = phone ? width - edge : width - edge - stripStop;
  const openX = phone ? width - edge - stripOpen : stopX - 10 - stripOpen;
  const stripTitleX = phone ? 16 : 24 + labelWidth * 0.86 + 22;
  const valueRoom = valueWidth > 0 && !phone ? valueWidth + 22 : 0;
  const titleRoom = openX - 16 - valueRoom - stripTitleX;

  return {
    full: {
      label: {
        x: pad,
        y: buttonY - (phone ? 118 : 150),
        scale: phone ? 0.84 : 1,
        opacity: 1,
      },
      title: {
        x: pad,
        y: buttonY - (phone ? 92 : 120),
        scale: phone ? 0.6 : 1,
        opacity: 1,
        room: width - pad * 2,
      },
      open: {
        x: pad,
        y: buttonY,
        width: fullOpen,
        height: buttonH,
        font: fullFont,
        opacity: 1,
      },
      stop: {
        x: pad + fullOpen + (phone ? 10 : 12),
        y: buttonY,
        width: fullStop,
        height: buttonH,
        font: phone ? 14 : 16,
        opacity: 1,
      },
    },
    strip: {
      label: phone
        ? { x: 16, y: 33, scale: 0.72, opacity: valueWidth > 0 ? 0 : 1 }
        : { x: 24, y: strip / 2 - 11, scale: 0.86, opacity: 1 },
      title: {
        x: stripTitleX,
        y: phone ? 9 : strip / 2 - 12,
        scale: phone ? 0.36 : 0.42,
        // От названия уцелели бы две буквы: состояние и таймер важнее.
        opacity: titleRoom < 60 ? 0 : 1,
        room: Math.max(60, titleRoom),
      },
      open: {
        x: openX,
        y: edge,
        width: stripOpen,
        height: stripH,
        font: phone ? 14 : narrow ? 15 : 16,
        opacity: 1,
      },
      stop: {
        x: stopX,
        y: edge,
        width: stripStop,
        height: stripH,
        font: 14,
        opacity: phone ? 0 : 1,
      },
    },
    idle: {
      label: { x: pad, y: idle - (phone ? 156 : 164), scale: 0.9, opacity: 1 },
      title: {
        x: pad,
        y: idle - (phone ? 130 : 140),
        scale: phone ? 0.6 : 0.72,
        opacity: 1,
        room: width - pad * 2,
      },
      open: {
        x: pad,
        y: idle - (phone ? 66 : 80),
        width: phone ? 140 : 160,
        height: phone ? 48 : 50,
        font: 16,
        opacity: 1,
      },
      stop: {
        x: pad + 172,
        y: idle - 80,
        width: fullStop,
        height: 50,
        font: 14,
        opacity: 0,
      },
    },
    meta: { x: pad, y: buttonY - (phone ? 48 : 58) },
    value: { x: phone ? 16 : openX - 22, y: phone ? 31 : strip / 2 - 14 },
  };
}

export function stageGeometry(input: StageInput): StageGeometry {
  const sizes = stageSizes(input.width);
  const { idle } = input;
  const open = lerp(sizes.full, sizes.idle, idle);
  const slot = lerp(open, sizes.strip, input.strip) * input.shown;
  const stuck = Math.max(0, input.pin - input.natural);
  const height = Math.max(
    Math.min(sizes.strip, slot),
    slot - stuck * (1 - idle),
  );
  const progress =
    clamp((sizes.full - height) / (sizes.full - sizes.strip)) * (1 - idle);

  const at = layouts(input, sizes);
  const place = <K extends "label" | "title" | "open" | "stop">(key: K) =>
    mix<Record<string, number>>(
      mix<Record<string, number>>(at.full[key], at.strip[key], progress),
      at.idle[key],
      idle,
    );
  // Название уходит вправо раньше, чем подпись доезжает до верха: иначе они пересекаются.
  const title = place("title");
  const titleX = lerp(
    at.full.title.x,
    at.strip.title.x,
    clamp(progress * 1.65),
  );
  const titleY = lerp(at.full.title.y, at.strip.title.y, progress ** 1.3);
  const stop = place("stop") as StageItems["stop"];

  return {
    slot,
    height,
    shift: idle === 0 ? 0 : -stuck * idle,
    progress,
    items: {
      label: place("label") as StageItems["label"],
      title: {
        ...(title as StageItems["title"]),
        x: lerp(titleX, at.idle.title.x, idle),
        y: lerp(titleY, at.idle.title.y, idle),
      },
      meta: {
        x: at.meta.x,
        y: lerp(at.meta.y, sizes.strip, progress),
        opacity: clamp(1 - progress * 3) * (1 - idle),
      },
      value: {
        ...at.value,
        opacity: clamp((progress - 0.72) / 0.28) * (1 - idle),
      },
      open: place("open") as StageItems["open"],
      // На телефоне «Вернуться» выталкивает её за край — гаснет раньше, чем обрежется.
      stop: sizes.phone
        ? { ...stop, opacity: clamp(1 - progress * 4) * (1 - idle) }
        : stop,
    },
  };
}
