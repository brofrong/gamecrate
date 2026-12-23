import { useCallback, useRef } from "react";

const KNOCKS = 10;
const MAX_GAP_MS = 2_000;

/** Обработчик нажатия: `onDone` — после десяти подряд. */
export const useKnock = (onDone: () => void): (() => void) => {
  const count = useRef(0);
  const last = useRef(0);
  return useCallback(() => {
    const now = Date.now();
    count.current = now - last.current < MAX_GAP_MS ? count.current + 1 : 1;
    last.current = now;
    if (count.current < KNOCKS) return;
    count.current = 0;
    onDone();
  }, [onDone]);
};
