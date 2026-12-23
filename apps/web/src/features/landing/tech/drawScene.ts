// Один кадр сцены. Всё, что меняется, приходит параметрами: прокрутка, время, полёт, источник
// картинки — рисование ничего не помнит.
import {
  drawCard,
  drawKeycap,
  drawLaptop,
  drawLaptopFlash,
  drawServer,
  type Ctx,
  type Paint,
  type Rgb,
  rgba,
} from "./drawHardware";
import type { Flow, FlyingFrame } from "./flow";
import {
  BEZEL,
  type Point,
  pointOn,
  type Rect,
  type SceneLayout,
} from "./layout";
import { clamp01, lerp, type ScenePhase, smooth } from "./timeline";

/** Картинка игры: видео, а пока его кадров нет — постер. */
export type Picture = {
  image: CanvasImageSource;
  width: number;
  height: number;
};
/** Уменьшенный снимок кадра. */
export type Snapshot = HTMLCanvasElement;
export type Cursor = { x: number; y: number } | undefined;

const PACKETS = { cols: 24, rows: 14 };
const PIXELS = { cols: 12, rows: 7 };
const LANES = 16;
/** Детерминированный шум −1..1: разброс частиц одинаков в каждом кадре. */
const NOISE: ReadonlyArray<number> = (() => {
  let seed = 11;
  return Array.from({ length: 640 }, () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  });
})();
const noise = (i: number) => NOISE[i % NOISE.length] as number;

const lerpRect = (a: Rect, b: Rect, k: number): Rect => ({
  x: lerp(a.x, b.x, k),
  y: lerp(a.y, b.y, k),
  w: lerp(a.w, b.w, k),
  h: lerp(a.h, b.h, k),
});
const centered = (cx: number, cy: number, w: number): Rect => ({
  x: cx - w / 2,
  y: cy - (w * 9) / 32,
  w,
  h: (w * 9) / 16,
});
const inset = (r: Rect, by: number): Rect => ({
  x: r.x + by,
  y: r.y + by,
  w: r.w - by * 2,
  h: r.h - by * 2,
});

/** Снимок обходит курсор: пиксели в радиусе раздвигаются, остальные стоят на месте. */
export const pushFromCursor = (
  x: number,
  y: number,
  cursor: { x: number; y: number },
  radius: number,
): Point => {
  const dx = x - cursor.x;
  const dy = y - cursor.y;
  const d = Math.hypot(dx, dy);
  if (d >= radius || d === 0) return [x, y];
  const k = ((1 - d / radius) * radius * 0.75) / d;
  return [x + dx * k, y + dy * k];
};

type Badge = { x: number; y: number; key: string };

/** Возвращает место буквы над кадром-ответом: её рисуют поверх всех кадров. */
const drawFlyingFrame = (
  ctx: Ctx,
  paint: Paint,
  layout: SceneLayout,
  frame: FlyingFrame<Snapshot>,
  cursor: Cursor,
): Badge | undefined => {
  const { u, image, key } = frame;
  const { laptop, narrow, outPath } = layout;
  const [x, y] = pointOn(outPath, Math.min(1, u / 0.92));
  const w = lerp(
    narrow ? 34 : 48,
    Math.min(210, laptop.w * 0.28),
    smooth(0, 0.85, u),
  );
  const h = (w * 9) / 16;
  const arrived = smooth(0.8, 1, u);
  const edge = key ? "#fff" : rgba(paint.accents[0], 0.75);

  if (arrived > 0) {
    // Снимок старше того, что уже на экране, поэтому картинка гаснет сразу, а рамка дорастает.
    const r = lerpRect(
      { x: x - w / 2, y: y - h / 2, w, h },
      inset(laptop, BEZEL),
      arrived,
    );
    ctx.globalAlpha = clamp01(1 - arrived * 3.6) * 0.95;
    ctx.drawImage(image, r.x, r.y, r.w, r.h);
    ctx.globalAlpha = (1 - arrived) * (key ? 1 : 0.45);
    ctx.strokeStyle = edge;
    ctx.lineWidth = key ? 3 : 1.5;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.globalAlpha = 1;
    return undefined;
  }

  // У видеокарты кадр лежит в изометрии, к экрану распрямляется.
  const skew = (1 - smooth(0.1, 0.6, u)) * 0.5;
  const built = smooth(0, 0.3, u);
  const radius = narrow ? 60 : 95;
  const local = cursor && {
    x: cursor.x - x,
    y: cursor.y - y - skew * (cursor.x - x),
  };
  const near =
    local !== undefined &&
    Math.hypot(
      Math.max(0, Math.abs(local.x) - w / 2),
      Math.max(0, Math.abs(local.y) - h / 2),
    ) < radius;

  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, skew, 0, 1, 0, 0);
  if (built >= 1 && !near) {
    ctx.drawImage(image, -w / 2, -h / 2, w, h);
    ctx.strokeStyle = edge;
    ctx.lineWidth = key ? 2.5 : 1;
    ctx.strokeRect(-w / 2, -h / 2, w, h);
  } else {
    const { cols, rows } = PIXELS;
    const cw = w / cols;
    const ch = h / rows;
    const sw = image.width / cols;
    const sh = image.height / rows;
    const loose = (1 - built) ** 1.6;
    ctx.globalAlpha = clamp01(0.35 + built);
    for (let n = 0; n < cols * rows; n++) {
      const i = n % cols;
      const j = Math.floor(n / cols);
      const homeX = (i + 0.5) * cw - w / 2 + noise(n) * loose * w * 1.5;
      const homeY = (j + 0.5) * ch - h / 2 + noise(n + 90) * loose * w * 1.3;
      const [px, py] = local
        ? pushFromCursor(homeX, homeY, local, radius)
        : [homeX, homeY];
      if (built < 0.35) {
        ctx.fillStyle = rgba(paint.accents[n % 4] as Rgb);
        ctx.fillRect(px - cw * 0.35, py - cw * 0.35, cw * 0.7, cw * 0.7);
      } else {
        ctx.drawImage(
          image,
          i * sw,
          j * sh,
          sw,
          sh,
          px - cw / 2,
          py - ch / 2,
          cw + 0.4,
          ch + 0.4,
        );
      }
    }
  }
  ctx.restore();
  return key && built > 0.5 ? { x, y: y - h / 2 - 20, key } : undefined;
};

export type SceneFrame = {
  layout: SceneLayout;
  phase: ScenePhase;
  /** Время сцены, мс; при reduced motion стоит. */
  time: number;
  /** Угол вентиляторов: растёт быстрее, пока сервер «горячий». */
  fan: number;
  flow: Flow<Snapshot>;
  picture: Picture | undefined;
  /** Уменьшенная картинка для пакетов: 336 вырезок из 1080p-видео за кадр дороги. */
  thumb: Snapshot | undefined;
  cursor: Cursor;
};

export const drawScene = (ctx: Ctx, paint: Paint, f: SceneFrame): void => {
  const { layout, phase, time, picture, thumb } = f;
  const { width: W, height: H, top } = layout;
  const free = H - top;
  const cx = W / 2;
  const cy = top + free * 0.46;
  ctx.clearRect(0, 0, W, H);

  // Свечение гаснет до верхнего и нижнего края: обрезанное, оно рисует шов с соседними блоками.
  const rx = Math.max(W, H) * 0.6;
  const ry = Math.min(cy, H - cy);
  const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
  const haloAlpha = 0.28 * (1 - phase.dock);
  halo.addColorStop(0, rgba(paint.accents[1], haloAlpha));
  halo.addColorStop(0.5, rgba(paint.accents[1], haloAlpha * 0.36));
  halo.addColorStop(0.8, rgba(paint.accents[1], haloAlpha * 0.07));
  halo.addColorStop(1, rgba(paint.accents[1], 0));
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);
  ctx.fillStyle = halo;
  ctx.fillRect(-rx, -rx, rx * 2, rx * 2);
  ctx.restore();

  const cardW = Math.min(W * 0.88, free * 1.7, 960);
  if (phase.card > 0) {
    ctx.globalAlpha = phase.card;
    drawCard(ctx, paint, cx, cy, cardW * lerp(0.86, 1, phase.card), time / 170);
    ctx.globalAlpha = 1;
  }

  const laneGap = (free * 0.7) / LANES;
  const laneY = (n: number) =>
    cy + (n - (LANES - 1) / 2) * laneGap + Math.sin(n * 1.7) * laneGap * 0.2;
  if (phase.network > 0) {
    for (let i = 0; i < LANES; i++) {
      const line = ctx.createLinearGradient(0, 0, W, 0);
      const mid = paint.accents[i % 3] as Rgb;
      line.addColorStop(0, rgba(paint.accents[2], 0));
      line.addColorStop(0.5, rgba(mid, 0.55 * phase.network));
      line.addColorStop(1, rgba(paint.accents[0], 0));
      ctx.fillStyle = line;
      ctx.fillRect(0, laneY(i), W, 1.5);
    }
  }

  const middle = centered(cx, cy, Math.min(W * 0.86, (free - 60) * 1.6, 960));
  const laptop = lerpRect(middle, layout.laptop, phase.dock);
  if (phase.laptop > 0) {
    ctx.globalAlpha = phase.laptop;
    drawLaptop(ctx, paint, laptop);
    ctx.globalAlpha = 1;
  }

  const born = centered(cx, cy, Math.min(W * 0.62, free * 1.05, 680));
  const view = lerpRect(born, inset(laptop, BEZEL), phase.grow);
  const whole =
    phase.gather >= 1 || (phase.assemble >= 1 && phase.scatter <= 0);
  if (whole && picture) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(view.x, view.y, view.w, view.h, phase.gather >= 1 ? 9 : 4);
    ctx.clip();
    ctx.drawImage(picture.image, view.x, view.y, view.w, view.h);
    ctx.restore();
  } else if (whole) {
    ctx.fillStyle = paint.body(0.7);
    ctx.fillRect(view.x, view.y, view.w, view.h);
  } else {
    drawPackets(ctx, paint, {
      phase,
      time,
      thumb,
      view,
      W,
      cx,
      cy,
      free,
      cardW,
      laneY,
    });
  }

  if (phase.server > 0) {
    const { server } = layout;
    ctx.globalAlpha = phase.server;
    drawServer(
      ctx,
      paint,
      { ...server, x: server.x - (1 - phase.server) * server.s * 1.6 },
      time,
      f.fan,
      f.flow.heat,
    );
    ctx.globalAlpha = 1;
  }

  if (phase.controls > 0) {
    const [from, c1, c2, to] = layout.backPath;
    ctx.save();
    ctx.globalAlpha = phase.controls;
    ctx.beginPath();
    ctx.moveTo(...from);
    ctx.bezierCurveTo(...c1, ...c2, ...to);
    ctx.setLineDash([3, 9]);
    ctx.lineDashOffset = -time / 28;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(170,174,205,0.6)";
    ctx.stroke();
    ctx.restore();
    if (f.flow.flash > 0) drawLaptopFlash(ctx, layout.laptop, f.flow.flash);
    // Дальние кадры — под ближними.
    const badges = [...f.flow.frames]
      .sort((a, b) => a.u - b.u)
      .map((frame) => drawFlyingFrame(ctx, paint, layout, frame, f.cursor));
    for (const badge of badges) {
      if (badge) drawKeycap(ctx, paint, badge.x, badge.y, badge.key, 26);
    }
    for (const { u, key } of f.flow.chips) {
      const [x, y] = pointOn(layout.backPath, smooth(0, 1, u) * 0.98);
      drawKeycap(ctx, paint, x, y, key, lerp(38, 24, u));
    }
  }
};

/** Кадр, разобранный на пакеты: вентиляторы → кадр → линии сети → экран ноутбука. */
const drawPackets = (
  ctx: Ctx,
  paint: Paint,
  s: {
    phase: ScenePhase;
    time: number;
    thumb: Snapshot | undefined;
    view: Rect;
    W: number;
    cx: number;
    cy: number;
    free: number;
    cardW: number;
    laneY: (n: number) => number;
  },
) => {
  const { cols, rows } = PACKETS;
  const { phase, time, thumb, view, W } = s;
  const cw = view.w / cols;
  const ch = view.h / rows;
  const sw = (thumb?.width ?? 0) / cols;
  const sh = (thumb?.height ?? 0) / rows;
  for (let n = 0; n < cols * rows; n++) {
    const i = n % cols;
    const j = Math.floor(n / cols);
    const homeX = view.x + (i + 0.5) * cw;
    const homeY = view.y + (j + 0.5) * ch;
    const built = smooth(
      0,
      1,
      phase.assemble * 1.7 - (noise(n) * 0.5 + 0.5) * 0.7,
    );
    // Пиксель кружит в своём из трёх вентиляторов.
    const fan = (n % 3) - 1;
    const angle = (time / 500) * (fan === 0 ? -1 : 1) + n * 2.4;
    const orbit = s.cardW * 0.15 * (0.25 + 0.75 * Math.abs(noise(n + 60)));
    let x = lerp(
      s.cx + fan * s.cardW * 0.33 + Math.cos(angle) * orbit,
      homeX,
      built,
    );
    let y =
      lerp(s.cy + Math.sin(angle) * orbit, homeY, built) -
      (1 - built) * built * s.free * 0.6;
    let scale = lerp(0.3, 1, built);
    let alpha = lerp(0.75, 1, built);
    // Правый край кадра улетает первым и первым же складывается.
    const late = (1 - i / cols) * 0.8;
    const sent =
      smooth(0, 1, phase.scatter * 1.8 - late) *
      (1 - smooth(0, 1, phase.gather * 1.8 - late));
    if (sent > 0) {
      const along =
        (noise(n + 200) * 0.5 +
          0.5 +
          (time / 2600) * (1 + noise(n + 20) * 0.35)) %
        1;
      x = lerp(x, -40 + along * (W + 80), sent);
      y = lerp(y, s.laneY((n * 7) % LANES), sent);
      scale = lerp(scale, 0.62, sent);
      alpha *= lerp(1, Math.sin(along * Math.PI), sent);
    }
    ctx.globalAlpha = alpha;
    if (built < 0.45 || !thumb) {
      ctx.fillStyle = rgba(paint.accents[n % 4] as Rgb);
      ctx.fillRect(
        x - (cw * scale) / 2,
        y - (ch * scale) / 2,
        cw * scale,
        ch * scale,
      );
    } else {
      ctx.drawImage(
        thumb,
        i * sw,
        j * sh,
        sw,
        sh,
        x - (cw * scale) / 2,
        y - (ch * scale) / 2,
        cw * scale * (1 + sent * 0.7) + 0.5,
        ch * scale + 0.5,
      );
    }
  }
  ctx.globalAlpha = 1;
};
