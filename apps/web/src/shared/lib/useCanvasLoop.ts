// Рисуем только пока видно; при reduced motion — по одному кадру вместо rAF. `draw` читается из
// ref, чтобы новое замыкание на каждом рендере не перезапускало цикл.
import { type RefObject, useEffect, useRef } from "react";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";

export type CanvasSize = { width: number; height: number };
export type DrawFrame = (
  ctx: CanvasRenderingContext2D,
  size: CanvasSize,
  time: number,
) => void;

export type CanvasLoopOptions = {
  /** Потолок плотности пикселей canvas. */
  maxRatio?: number;
  /** Кадры стабильно дольше стольких мс — плотность падает до 1, если это их ускоряет. */
  slowFrameMs?: number;
};

/** По скольким кадрам судим о скорости. */
const SAMPLE = 60;
/** Столько медленных замеров подряд — уже не случайная заминка. */
const SLOW_SAMPLES = 3;
/** Снижение плотности оправдано, если кадр стал короче хотя бы до этой доли. */
const WORTH = 0.85;
/** Такой разрыв между кадрами — свёрнутая вкладка, а не медленная отрисовка. */
const GAP_MS = 250;

export function useCanvasLoop(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  draw: DrawFrame,
  { maxRatio = Infinity, slowFrameMs = Infinity }: CanvasLoopOptions = {},
): void {
  const reduced = usePrefersReducedMotion();
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const host = canvas.parentElement ?? canvas;

    const size: CanvasSize = { width: 0, height: 0 };
    let visible = typeof IntersectionObserver === "undefined";
    let frame = 0;
    let limit = maxRatio;
    let last = 0;
    let gaps: number[] = [];
    let slow = 0;
    /** Кадр до снижения плотности: с ним сравниваем, помогло ли. */
    let before = 0;
    let settled = slowFrameMs === Infinity;

    const resize = () => {
      const dpr = Math.min(limit, window.devicePixelRatio || 1);
      const box = host.getBoundingClientRect();
      size.width = box.width;
      size.height = box.height;
      canvas.width = Math.max(1, Math.round(box.width * dpr));
      canvas.height = Math.max(1, Math.round(box.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    // Браузер сам держит 30 fps в режиме энергосбережения: там снижение ничего не даёт, только
    // мылит картинку, поэтому возвращаем как было.
    const judge = (median: number) => {
      if (before) {
        settled = true;
        if (median <= before * WORTH) return;
        limit = maxRatio;
        resize();
        return;
      }
      slow = median > slowFrameMs ? slow + 1 : 0;
      if (slow < SLOW_SAMPLES) return;
      before = median;
      limit = 1;
      resize();
    };
    const once = () => drawRef.current(ctx, size, performance.now());
    const tick = (time: number) => {
      frame = 0;
      if (!visible) return;
      const gap = time - last;
      last = time;
      if (!settled && gap < GAP_MS && (before || canvas.width > size.width)) {
        gaps.push(gap);
        if (gaps.length === SAMPLE) {
          const median = gaps.sort((a, b) => a - b)[SAMPLE / 2] ?? 0;
          gaps = [];
          judge(median);
        }
      }
      drawRef.current(ctx, size, time);
      frame = requestAnimationFrame(tick);
    };
    const start = () => {
      if (reduced) {
        once();
        return;
      }
      if (visible && !frame) frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };

    const onResize = () => {
      resize();
      start();
    };
    resize();
    window.addEventListener("resize", onResize);

    let observer: IntersectionObserver | undefined;
    if (!visible) {
      observer = new IntersectionObserver(
        (entries) => {
          visible = entries.some((e) => e.isIntersecting);
          if (visible) start();
          else stop();
        },
        { threshold: 0.05 },
      );
      observer.observe(host);
    } else {
      start();
    }

    return () => {
      stop();
      observer?.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [canvasRef, reduced, maxRatio, slowFrameMs]);
}
