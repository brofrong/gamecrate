// Ролик играет, только пока виден на экране и `active`; при reduced motion стоит на постере.
import { type RefObject, useEffect, useState } from "react";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";

export function usePlayWhenVisible(
  ref: RefObject<HTMLVideoElement | null>,
  active: boolean,
): void {
  const reduced = usePrefersReducedMotion();
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === "undefined",
  );

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => setVisible(entries.some((e) => e.isIntersecting)),
      { threshold: 0.05 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (active && visible && !reduced) {
      // Автоплей без звука браузеры разрешают; отказ (энергосбережение) — остаётся постер.
      el.play()?.catch(() => {});
    } else {
      el.pause();
    }
  }, [ref, active, visible, reduced]);
}
