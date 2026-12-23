import { useEffect, useRef, useState } from "react";
import { useBrand } from "@/brands";
import { Badge } from "@/features/achievements";
import { achievements } from "./data";
import { SectionHead } from "./SectionHead";

/** Рисунки весят как половина страницы: грузим их, только когда до блока остался экран. */
function useNear() {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    const el = ref.current;
    if (el === null || near) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "100% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return [ref, near] as const;
}

export function Achievements() {
  const brand = useBrand();
  const [ref, near] = useNear();
  return (
    <section id="ach" className="relative py-[110px]">
      <div className="mx-auto max-w-[1180px] px-7">
        <SectionHead label="Ачивки" title="Играй и собирай">
          Больше сотни наград за то, как ты играешь на {brand.name}. Одни
          выпадают только в праздники, другие секретные: узнаешь, когда
          получишь.
        </SectionHead>
        <div
          ref={ref}
          className="grid grid-cols-2 gap-x-4 gap-y-9 min-[960px]:grid-cols-4"
        >
          {achievements.map(({ id, rarity, title, text, day }) => (
            <div key={id} className="flex flex-col items-center text-center">
              <div className="aspect-[144/164] w-[min(150px,100%)] transition-transform duration-200 motion-safe:hover:-translate-y-1">
                {near && <Badge id={id} rarity={rarity} state="open" />}
              </div>
              <b className="mt-3 text-[16px] tracking-[-0.01em]">{title}</b>
              <span className="mt-0.5 max-w-[22ch] text-[14px] leading-[1.4] text-brand-muted">
                {text}
              </span>
              {day && (
                <span className="mt-1.5 text-[13px] font-semibold text-brand-warn">
                  {day}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
