// Плашка во время игры. Показывает только то, что пришло, пока она на экране: старые
// нераспечатанные игрок и так увидит точкой в меню.
import { useEffect, useRef, useState } from "react";
import { Badge } from "./Badge";
import { useUnopened } from "./useNewAchievements";

const SHOW_MS = 5_000;

export function AchievementToast({ showMs = SHOW_MS }: { showMs?: number }) {
  const unopened = useUnopened();
  const before = useRef<number | undefined>(undefined);
  const [fresh, setFresh] = useState(0);

  useEffect(() => {
    if (unopened === undefined) return;
    const known = before.current;
    before.current = unopened;
    if (known !== undefined && unopened > known)
      setFresh((count) => count + unopened - known);
  }, [unopened]);

  useEffect(() => {
    if (fresh === 0) return;
    const timer = setTimeout(() => setFresh(0), showMs);
    return () => clearTimeout(timer);
  }, [fresh, showMs]);

  return (
    // Ниже кнопки меню и подсказки «на весь экран»: они в том же углу.
    <div
      role="status"
      className="pointer-events-none absolute top-24 right-3 z-30 max-w-[calc(100%-2rem)]"
    >
      {fresh > 0 && (
        <div className="ach-toast flex items-center gap-3 rounded-2xl bg-[#0d0f14]/90 py-2.5 pr-4.5 pl-2.5 text-[#eef1ff] shadow-lg">
          <Badge rarity="common" state="sealed" className="w-14 shrink-0" />
          <div>
            <b className="block text-[15px]">
              {fresh === 1 ? "Новая ачивка" : `Новые ачивки: ${fresh}`}
            </b>
            <span className="text-sm text-[#b9c0dc]">
              {fresh === 1 ? "Открой её после игры" : "Открой их после игры"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
