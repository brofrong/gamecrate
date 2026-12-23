import { ChevronLeft, ChevronRight } from "lucide-react";
import type * as React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";

const arrowClassName =
  "hidden size-9 items-center justify-center rounded-full bg-white/10 text-[#eef1ff] outline-none transition hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-brand-accent disabled:opacity-30 disabled:hover:bg-white/10 md:flex";

/** Горизонтальная лента; стрелки листают почти на экран и гаснут у края. Всё влезло — их нет. */
export function Shelf({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });

  const measure = useCallback(() => {
    const el = list.current;
    if (el === null) return;
    const start = el.scrollLeft <= 1;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    setEdges((known) =>
      known.start === start && known.end === end ? known : { start, end },
    );
  }, []);

  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure, children]);

  // Плавность задаёт CSS (`motion-safe:scroll-smooth`), а не `behavior`: так её отключает
  // системная настройка «меньше движения».
  const scroll = (direction: 1 | -1) => {
    const el = list.current;
    el?.scrollBy({ left: direction * el.clientWidth * 0.85 });
  };

  return (
    <section aria-label={title} className="flex flex-col gap-3.5">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#eef1ff]">{title}</h2>
          <p className="text-sm text-[#8a90a8]">{hint}</p>
        </div>
        <div className={cn("flex gap-2", edges.start && edges.end && "hidden")}>
          <button
            type="button"
            aria-label={`${title}: назад`}
            disabled={edges.start}
            onClick={() => scroll(-1)}
            className={arrowClassName}
          >
            <ChevronLeft className="size-5" />
          </button>
          <button
            type="button"
            aria-label={`${title}: вперёд`}
            disabled={edges.end}
            onClick={() => scroll(1)}
            className={arrowClassName}
          >
            <ChevronRight className="size-5" />
          </button>
        </div>
      </div>
      {/* Отступ сверху и по бокам: прокрутка обрезает подъём карточки и рамку фокуса. */}
      <ul
        ref={list}
        onScroll={measure}
        className="-mx-4 flex snap-x scroll-px-4 gap-4 overflow-x-auto px-4 pt-1.5 pb-2 [scrollbar-width:none] motion-safe:scroll-smooth md:-mx-1.5 md:scroll-px-1.5 md:px-1.5 [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </ul>
    </section>
  );
}
