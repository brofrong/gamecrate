// Короткий ролик Steam поверх картинки: проявляется, только когда пошли кадры, — до того и при
// ошибке видна картинка.
import type { StoreInfo } from "@cg/rpc";
import { useState } from "react";
import { prefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import { cn } from "@/shared/lib/utils";

/**
 * Ролик весит 2–3 МБ: не грузим его на телефоне, при экономии трафика и если человек
 * попросил систему убрать анимации.
 */
export function clipsAllowed(): boolean {
  if (typeof window.matchMedia !== "function") return false;
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection;
  return (
    window.matchMedia("(hover: hover) and (min-width: 768px)").matches &&
    connection?.saveData !== true &&
    !prefersReducedMotion()
  );
}

export function ClipVideo({
  clip,
  className,
}: {
  clip: NonNullable<StoreInfo["clip"]>;
  className?: string;
}) {
  const [playing, setPlaying] = useState(false);
  return (
    <video
      aria-hidden
      tabIndex={-1}
      autoPlay
      muted
      loop
      playsInline
      onPlaying={() => setPlaying(true)}
      className={cn(
        "pointer-events-none absolute inset-0 size-full object-cover transition-opacity duration-500",
        playing ? "opacity-100" : "opacity-0",
        className,
      )}
    >
      <source src={clip.webm} type="video/webm" />
      <source src={clip.mp4} type="video/mp4" />
    </video>
  );
}
