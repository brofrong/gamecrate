// Картинка сцены и заливка прогресса. Пока игра загружается, картинка чёрно-белая, а поверх неё
// слева направо открывается цветной слой: он обрезан, а не сжат, поэтому арт не искажается.
import { useState } from "react";
import { cn } from "@/shared/lib/utils";

const artClassName =
  "absolute inset-x-0 top-0 h-[var(--stage-full)] w-full object-cover object-[50%_25%] [transform:translateY(var(--stage-art-y,0px))]";

export function StageArt({
  images,
  fill,
}: {
  images: ReadonlyArray<string>;
  /** 0…1; `null` — игра не загружается. */
  fill: number | null;
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const src = images.find((url) => !failed.has(url));
  const loading = fill !== null;
  // Без загрузки цвет открыт целиком. Новая загрузка начинает со своего слоя: иначе заливка
  // поехала бы назад, от полной к нулю.
  const [layer, setLayer] = useState({ run: 0, loading });
  if (layer.loading !== loading)
    setLayer({ run: layer.run + (loading ? 1 : 0), loading });
  const percent = (fill ?? 1) * 100;
  const onError = () => {
    if (src !== undefined) setFailed((prev) => new Set(prev).add(src));
  };

  return (
    <div aria-hidden className="absolute inset-0 -z-10">
      {src !== undefined && (
        <img
          src={src}
          alt=""
          onError={onError}
          className={cn(
            artClassName,
            "transition-[filter] duration-700 motion-reduce:transition-none",
            loading && "brightness-[.42] grayscale",
          )}
        />
      )}
      <div
        key={layer.run}
        data-testid="stage-fill"
        className="motion-reduce:transition-none absolute inset-0 transition-[clip-path] duration-1000 ease-linear"
        style={{ clipPath: `inset(0 ${100 - percent}% 0 0)` }}
      >
        {src !== undefined && <img src={src} alt="" className={artClassName} />}
        <div
          className={cn(
            "stage-gradient absolute inset-0 transition-opacity duration-700 motion-reduce:transition-none",
            src === undefined
              ? "opacity-100"
              : loading
                ? "opacity-[var(--stage-tint-loading,.86)]"
                : "opacity-[var(--stage-tint,0)]",
          )}
        />
      </div>
      {loading && (
        <div
          className="absolute inset-y-0 w-[3px] -translate-x-full bg-white shadow-[0_0_22px_5px_rgb(var(--brand-glow-rgb)/.7)] transition-[left] duration-1000 ease-linear motion-reduce:transition-none"
          style={{ left: `${percent}%` }}
        />
      )}
      <div
        className={cn(
          "absolute inset-0 bg-[linear-gradient(90deg,#070912e8_0%,#070912a0_40%,#07091210_75%)] group-data-[phone=true]/stage:bg-[linear-gradient(0deg,#070912f0_0%,#070912c0_55%,#07091258_100%)]",
          loading
            ? "opacity-[var(--stage-scrim-loading,.5)]"
            : "opacity-[var(--stage-scrim,1)]",
        )}
      />
    </div>
  );
}
