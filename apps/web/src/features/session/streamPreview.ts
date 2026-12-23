// Живая картинка на экране загрузки — тот же iframe трансляции, уменьшенный через `transform`.
// Настоящий размер iframe менять нельзя: Selkies примет это за смену окна браузера.
import { type RefObject, useLayoutEffect } from "react";

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;

/** Все разрешения сессии (`displaySizeOf`) — 16:9; Selkies ставит кадр по центру окна. */
const VIDEO_RATIO = 16 / 9;
const RADIUS_PX = 8;

/** Стили для iframe во весь `stage`; `null` — раскладки ещё нет. Поля вокруг кадра срезаны. */
export function previewStyle(stage: Box, slot: Box) {
  const videoWidth = Math.min(stage.width, stage.height * VIDEO_RATIO);
  if (videoWidth <= 0 || slot.width <= 0) return null;
  const barX = (stage.width - videoWidth) / 2;
  const barY = (stage.height - videoWidth / VIDEO_RATIO) / 2;
  const scale = slot.width / videoWidth;
  const x = slot.left - stage.left - barX * scale;
  const y = slot.top - stage.top - barY * scale;
  return {
    transform: `translate(${x}px, ${y}px) scale(${scale})`,
    transformOrigin: "0 0",
    clipPath: `inset(${barY}px ${barX}px round ${RADIUS_PX / scale}px)`,
    // Выше экрана загрузки (`z-20`).
    zIndex: "30",
  };
}

const noPreview = {
  transform: "",
  transformOrigin: "",
  clipPath: "",
  zIndex: "",
};

/**
 * Держит iframe поверх места `slotRef`, пока оно есть на экране. Эффект — на каждый рендер:
 * подсказки над картинкой появляются и сдвигают место, не меняя его размера.
 */
export function useStreamPreview(
  rootRef: RefObject<HTMLElement | null>,
  frameRef: RefObject<HTMLIFrameElement | null>,
  slotRef: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    const root = rootRef.current;
    const frame = frameRef.current;
    const slot = slotRef.current;
    if (root === null || frame === null || slot === null) return;
    const place = () => {
      Object.assign(
        frame.style,
        previewStyle(
          root.getBoundingClientRect(),
          slot.getBoundingClientRect(),
        ) ?? noPreview,
      );
    };
    place();
    // `scroll` не всплывает: прокручивается экран загрузки внутри `root`.
    root.addEventListener("scroll", place, { capture: true, passive: true });
    window.addEventListener("resize", place);
    return () => {
      root.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
      Object.assign(frame.style, noPreview);
    };
  });
}
