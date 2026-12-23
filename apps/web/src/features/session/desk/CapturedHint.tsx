import { useEffect, useState } from "react";

const SHOWN_MS = 3_500;

/** Снизу: сверху Chrome показывает свою подсказку про Esc. */
export function CapturedHint({ captured }: { captured: boolean }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!captured) return;
    setShown(true);
    const timer = setTimeout(() => setShown(false), SHOWN_MS);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [captured]);
  if (!shown) return null;
  return (
    <div
      role="status"
      className="pointer-events-none absolute bottom-5 left-1/2 z-20 -translate-x-1/2 rounded-lg bg-black/80 px-4 py-2 text-sm whitespace-nowrap text-brand-text animate-in fade-in-0 motion-reduce:animate-none"
    >
      Мышь в игре.{" "}
      <kbd className="mx-0.5 rounded border border-white/35 px-1.5 text-xs font-semibold">
        Esc
      </kbd>{" "}
      вернёт её
    </div>
  );
}
