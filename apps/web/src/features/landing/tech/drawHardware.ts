// «Железо» сцены: видеокарта, сервер, ноутбук, летящая клавиша. Цвет корпусов берём от фона
// карточек витрины, свечения — от её акцентов.
import type { BrandPalette } from "@/shared/lib/brandColors";
import { LAPTOP_BASE, type Rect, type ServerBox } from "./layout";

export type Rgb = readonly [number, number, number];
export type Ctx = CanvasRenderingContext2D;

export const rgba = (c: Rgb, alpha = 1) =>
  `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;

const shade = (c: Rgb, k: number): string =>
  `rgb(${c.map((v) => Math.min(255, Math.round(v * k))).join()})`;

export type Paint = {
  accents: readonly [Rgb, Rgb, Rgb, Rgb];
  /** Корпус: чем больше `k`, тем светлее. */
  body: (k: number) => string;
  glow: (ctx: Ctx, rect: Rect) => void;
};

const GLOW = { pad: 80, w: 400, h: 250 };

/**
 * Свечение рисуем один раз и растягиваем: `shadowBlur` на пол-экрана каждый кадр в Safari
 * дорог. Середина вырезана, чтобы углы спрайта не выглядывали из-за скруглений корпуса.
 */
const glowSprite = (color: Rgb): HTMLCanvasElement | undefined => {
  const canvas = document.createElement("canvas");
  canvas.width = GLOW.w + GLOW.pad * 2;
  canvas.height = GLOW.h + GLOW.pad * 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  ctx.shadowColor = rgba(color, 0.75);
  ctx.shadowBlur = 70;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.roundRect(GLOW.pad, GLOW.pad, GLOW.w, GLOW.h, 16);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.globalCompositeOperation = "destination-out";
  ctx.fill();
  return canvas;
};

export const createPaint = (palette: BrandPalette): Paint => {
  const sprite = glowSprite(palette.accent2Rgb);
  return {
    accents: [
      palette.glowRgb,
      palette.accent2Rgb,
      palette.accent3Rgb,
      palette.mixRgb[1],
    ],
    body: (k) => shade(palette.cardRgb, k),
    glow: (ctx, { x, y, w, h }) => {
      if (!sprite) return;
      const px = (w * GLOW.pad) / GLOW.w;
      const py = (h * GLOW.pad) / GLOW.h;
      ctx.drawImage(sprite, x - px, y - py, w + px * 2, h + py * 2);
    },
  };
};

/** Вентилятор с центром в начале координат. */
const drawFan = (
  ctx: Ctx,
  paint: Paint,
  r: number,
  angle: number,
  heat: number,
) => {
  const circle = (radius: number) => {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
  };
  circle(r);
  ctx.fillStyle = paint.body(0.45);
  ctx.fill();
  ctx.save();
  ctx.rotate(angle);
  for (let i = 0; i < 9; i++) {
    ctx.rotate((Math.PI * 2) / 9);
    ctx.beginPath();
    ctx.moveTo(r * 0.2, 0);
    ctx.quadraticCurveTo(r * 0.55, -r * 0.32, r * 0.9, -r * 0.16);
    ctx.lineTo(r * 0.88, r * 0.14);
    ctx.quadraticCurveTo(r * 0.5, -r * 0.02, r * 0.2, r * 0.1);
    ctx.closePath();
    ctx.fillStyle = paint.body(i % 2 ? 2.7 : 3.3);
    ctx.fill();
  }
  ctx.restore();
  circle(r * 0.24);
  ctx.fillStyle = paint.body(1.35);
  ctx.fill();
  circle(r * 0.97);
  ctx.lineWidth = r * 0.07;
  ctx.strokeStyle = rgba(paint.accents[0], 0.6 + heat * 0.4);
  ctx.stroke();
};

/** Видеокарта анфас: центр (x, y), ширина `w`. */
export const drawCard = (
  ctx: Ctx,
  paint: Paint,
  x: number,
  y: number,
  w: number,
  angle: number,
) => {
  const h = w * 0.4;
  ctx.save();
  ctx.translate(x - w / 2, y - h / 2);
  paint.glow(ctx, { x: 0, y: 0, w, h });
  const metal = ctx.createLinearGradient(0, 0, w, h);
  metal.addColorStop(0, paint.body(3.2));
  metal.addColorStop(0.5, paint.body(1.75));
  metal.addColorStop(1, paint.body(2.4));
  ctx.fillStyle = metal;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, h * 0.09);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.28)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // Контакты PCIe.
  ctx.fillStyle = "#d9a83f";
  for (let i = 0; i < 22; i++) {
    ctx.fillRect(w * (0.2 + i * 0.0135), h, w * 0.008, h * 0.06);
  }
  ctx.fillStyle = paint.body(0.75);
  for (const cx of [0.335, 0.665]) {
    ctx.beginPath();
    ctx.moveTo(w * (cx - 0.012), h * 0.06);
    ctx.lineTo(w * (cx + 0.022), h * 0.06);
    ctx.lineTo(w * (cx + 0.005), h * 0.94);
    ctx.lineTo(w * (cx - 0.029), h * 0.94);
    ctx.fill();
  }
  const strip = ctx.createLinearGradient(0, 0, w, 0);
  strip.addColorStop(0, rgba(paint.accents[0]));
  strip.addColorStop(0.5, rgba(paint.accents[1]));
  strip.addColorStop(1, rgba(paint.accents[2]));
  ctx.fillStyle = strip;
  ctx.fillRect(w * 0.03, h * 0.025, w * 0.94, h * 0.022);
  for (let i = 0; i < 3; i++) {
    ctx.save();
    ctx.translate(w * (0.17 + i * 0.33), h * 0.51);
    drawFan(ctx, paint, h * 0.385, i % 2 ? -angle : angle, 1);
    ctx.restore();
  }
  ctx.restore();
};

const COS = 0.866;
const SIN = 0.5;

/** Сервер с видеокартой в изометрии. `t` — мс, для огоньков; `heat` — вспышка от нажатия. */
export const drawServer = (
  ctx: Ctx,
  paint: Paint,
  { x: cx, y: cy, s }: ServerBox,
  t: number,
  angle: number,
  heat: number,
) => {
  const [glow, accent2, accent3] = paint.accents;
  const alpha = ctx.globalAlpha;
  const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, s * 2.1);
  halo.addColorStop(0, rgba(accent2, 0.34 + heat * 0.3));
  halo.addColorStop(1, rgba(accent2, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(cx - s * 2.1, cy - s * 2.1, s * 4.2, s * 4.2);

  type P3 = readonly [number, number, number];
  const at = ([a, b, z]: P3): [number, number] => [
    cx + (a - b) * COS * s,
    cy + (a + b) * SIN * s - z * s,
  ];
  const side = (points: ReadonlyArray<P3>, fill: string, edge: string) => {
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(...at(p)) : ctx.moveTo(...at(p))));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  const box = (
    [a, b, z]: P3,
    [w, d, h]: P3,
    fills: { top: string; left: string; right: string },
    edge = "rgba(255,255,255,0.14)",
  ) => {
    const [a1, b1, z1] = [a + w, b + d, z + h];
    side(
      [
        [a, b1, z1],
        [a1, b1, z1],
        [a1, b1, z],
        [a, b1, z],
      ],
      fills.left,
      edge,
    );
    side(
      [
        [a1, b, z1],
        [a1, b1, z1],
        [a1, b1, z],
        [a1, b, z],
      ],
      fills.right,
      edge,
    );
    side(
      [
        [a, b, z1],
        [a1, b, z1],
        [a1, b1, z1],
        [a, b1, z1],
      ],
      fills.top,
      edge,
    );
  };
  // Рисуем на грани в её собственных координатах: единица — масштаб сервера.
  const onFace = (origin: P3, draw: () => void) => {
    ctx.save();
    ctx.transform(COS * s, SIN * s, 0, s, ...at(origin));
    draw();
    ctx.restore();
  };

  const [w, d] = [1.62, 1.12];
  const [a, b] = [-w / 2, -d / 2];
  for (let n = 0; n < 3; n++) {
    const z = -0.55 + n * 0.3;
    box([a + 0.03, b + 0.03, z - 0.05], [w - 0.06, d - 0.06, 0.05], {
      top: rgba(glow),
      left: rgba([glow, accent2, accent3][n] as Rgb, 0.75 + heat * 0.25),
      right: rgba(accent3, 0.8),
    });
    box([a, b, z], [w, d, 0.25], {
      top: paint.body(1.85),
      left: paint.body(1.35),
      right: paint.body(0.95),
    });
    onFace([a, b + d, z + 0.25], () => {
      for (let i = 0; i < 7; i++) {
        ctx.fillStyle = paint.body(2.25);
        ctx.fillRect(0.08 + i * 0.155, 0.06, 0.125, 0.13);
        ctx.fillStyle = paint.body(0.7);
        ctx.fillRect(0.095 + i * 0.155, 0.15, 0.095, 0.02);
      }
      for (let i = 0; i < 3; i++) {
        const on =
          heat > 0.3 ||
          Math.sin((t / 170) * (1 + i * 0.37) + n * 2.1 + i) > -0.2;
        ctx.fillStyle = !on
          ? paint.body(2.4)
          : i === 1
            ? rgba(glow)
            : "#3ddc97";
        ctx.beginPath();
        ctx.arc(1.27 + i * 0.1, 0.125, 0.026, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }

  const [gw, gd, gz] = [1.5, 0.66, 0.36];
  const [ga, gb] = [-gw / 2, -gd / 2];
  box([ga + 0.02, gb + 0.02, gz - 0.05], [gw - 0.04, gd - 0.04, 0.05], {
    top: rgba(glow),
    left: rgba(glow, 0.55 + heat * 0.45),
    right: rgba(accent2, 0.9),
  });
  box(
    [ga, gb, gz],
    [gw, gd, 0.2],
    { top: paint.body(2.65), left: paint.body(1.9), right: paint.body(1.5) },
    "rgba(255,255,255,0.3)",
  );
  ctx.save();
  ctx.transform(COS * s, SIN * s, -COS * s, SIN * s, ...at([ga, gb, gz + 0.2]));
  for (let i = 0; i < 3; i++) {
    ctx.save();
    ctx.translate(0.27 + i * 0.48, 0.33);
    drawFan(ctx, paint, 0.215, i % 2 ? -angle : angle, heat);
    ctx.restore();
  }
  ctx.restore();
  onFace([ga, gb + gd, gz + 0.2], () => {
    // Кегль меньше 1px браузеры округляют, поэтому надпись рисуем крупно и сжимаем.
    ctx.save();
    ctx.scale(0.01, 0.01);
    ctx.fillStyle = "#fff";
    ctx.font = '800 13px "Inter Variable", Inter, sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("GPU", 8, 10.5);
    ctx.restore();
    ctx.fillStyle = rgba(glow, 0.7 + heat * 0.3);
    ctx.fillRect(0.45, 0.085, 0.95, 0.035);
  });
  ctx.globalAlpha = alpha;
};

const LAPTOP_RADII = [16, 16, 6, 6];

export const drawLaptop = (ctx: Ctx, paint: Paint, rect: Rect) => {
  const { x, y, w, h } = rect;
  paint.glow(ctx, rect);
  ctx.fillStyle = paint.body(1.1);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, LAPTOP_RADII);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.lineWidth = 1;
  ctx.stroke();
  const { overhang, height } = LAPTOP_BASE;
  const base = ctx.createLinearGradient(0, y + h, 0, y + h + height);
  base.addColorStop(0, paint.body(2.6));
  base.addColorStop(1, paint.body(1.35));
  ctx.fillStyle = base;
  ctx.beginPath();
  ctx.roundRect(x - overhang, y + h, w + overhang * 2, height, [3, 3, 12, 12]);
  ctx.fill();
};

/** Вспышка рамки: пришёл ответ на нажатие. */
export const drawLaptopFlash = (
  ctx: Ctx,
  { x, y, w, h }: Rect,
  alpha: number,
) => {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, LAPTOP_RADII);
  ctx.stroke();
  ctx.restore();
};

/** Летящая клавиша с центром в (x, y). */
export const drawKeycap = (
  ctx: Ctx,
  paint: Paint,
  x: number,
  y: number,
  label: string,
  size: number,
) => {
  ctx.save();
  ctx.translate(x - size / 2, y - size / 2);
  ctx.fillStyle = rgba(paint.accents[0], 0.35);
  ctx.beginPath();
  ctx.roundRect(-4, -4, size + 8, size + 8, size * 0.34);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, size * 0.24);
  ctx.fill();
  ctx.fillStyle = paint.body(1.2);
  ctx.font = `800 ${size * 0.56}px "Inter Variable", Inter, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, size / 2, size * 0.54);
  ctx.restore();
};
