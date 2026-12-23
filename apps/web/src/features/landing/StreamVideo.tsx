// Нарезки из трейлеров Steam без звука: обычная (854×480, ~3,4 МБ) и `hd` для крупного экрана в
// «Технологии» (1080p, ~8 МБ). Грузится и играет, только пока виден на экране и `active`;
// при reduced motion — только постер.
import { type RefObject, useEffect, useRef, useState } from "react";
import poster from "@/assets/landing/landing-stream.jpg";
import hdPoster from "@/assets/landing/landing-stream-hd.jpg";
import hdSrc from "@/assets/landing/landing-stream-hd.mp4";
import src from "@/assets/landing/landing-stream.mp4";
import { usePrefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import { cn } from "@/shared/lib/utils";

export const streamPoster = (hd: boolean) => (hd ? hdPoster : poster);

export function StreamVideo({
  active = true,
  hd = false,
  className,
  videoRef,
}: {
  active?: boolean;
  hd?: boolean;
  className?: string;
  /** Снаружи нужен сам `<video>` (сцена «Технология» рисует его кадры). */
  videoRef?: RefObject<HTMLVideoElement | null>;
}) {
  const ownRef = useRef<HTMLVideoElement>(null);
  const ref = videoRef ?? ownRef;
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

  return (
    <video
      ref={ref}
      src={hd ? hdSrc : src}
      poster={streamPoster(hd)}
      muted
      loop
      playsInline
      preload="none"
      aria-hidden="true"
      className={cn("block size-full object-cover", className)}
    />
  );
}
