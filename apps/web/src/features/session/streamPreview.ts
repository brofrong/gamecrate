// Игра в блоке — на экране загрузки и между панелями: тот же iframe, уменьшенный через `transform`.
// Настоящий размер iframe менять нельзя: Selkies примет это за смену окна браузера.
import { type RefObject, useLayoutEffect } from "react";

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;

/** Все разрешения сессии (`displaySizeOf`) — 16:9; Selkies ставит кадр по центру окна. */
const VIDEO_RATIO = 16 / 9;

type Look = { readonly radiusPx: number; readonly zIndex: string };

/** Превью — выше экрана загрузки (`z-20`). */
const previewLook: Look = { radiusPx: 8, zIndex: "30" };

/** Стили для iframe во весь `stage`; `null` — раскладки ещё нет. Поля вокруг кадра срезаны. */
export function previewStyle(stage: Box, slot: Box, look = previewLook) {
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
    clipPath: `inset(${barY}px ${barX}px round ${look.radiusPx / scale}px)`,
    zIndex: look.zIndex,
  };
}

const noPreview = {
  transform: "",
  transformOrigin: "",
  clipPath: "",
  zIndex: "",
};

/**
 * Держит iframe поверх места `previewRef` или `gameRef` — того, что есть на экране. Эффект — на каждый рендер:
 * подсказки над картинкой появляются и сдвигают место, не меняя его размера.
 */
export function useStreamPreview(
  rootRef: RefObject<HTMLElement | null>,
  frameRef: RefObject<HTMLIFrameElement | null>,
  previewRef: RefObject<HTMLElement | null>,
  gameRef: RefObject<HTMLElement | null>,
  gameRadiusPx: number,
): void {
  useLayoutEffect(() => {
    const root = rootRef.current;
    const frame = frameRef.current;
    const slot = previewRef.current ?? gameRef.current;
    // Игра — ниже статистики и плашек поверх неё.
    const look =
      previewRef.current === null
        ? { radiusPx: gameRadiusPx, zIndex: "" }
        : previewLook;
    if (root === null || frame === null || slot === null) return;
    const place = () => {
      Object.assign(
        frame.style,
        previewStyle(
          root.getBoundingClientRect(),
          slot.getBoundingClientRect(),
          look,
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
