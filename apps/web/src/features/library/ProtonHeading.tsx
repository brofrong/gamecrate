// Заголовок фильтра ProtonDB с пояснением по кнопке «i». Пояснение раскрывается на месте:
// всплывающее окно живёт вне панели, и нажатие в нём закрывало бы «Фильтры».
import { type ProtonTier, tierLabel } from "@cg/rpc";
import { Info } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { PROTON_OPTIONS } from "./filterOptions";

export function ProtonHeading({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const infoId = useId();
  const infoRef = useRef<HTMLDivElement>(null);

  // Группа стоит внизу «Фильтров»: без прокрутки пояснение раскрылось бы за краем.
  useEffect(() => {
    if (open) infoRef.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  return (
    <div className={className}>
      <div className="flex items-center gap-1">
        <h3 className="text-[11px] font-semibold tracking-wider text-[#8a90a8] uppercase">
          ProtonDB
        </h3>
        <button
          type="button"
          aria-label="Что такое ProtonDB"
          aria-expanded={open}
          aria-controls={infoId}
          onClick={() => setOpen((value) => !value)}
          className={cn(
            "-my-1.5 flex size-7 items-center justify-center rounded-full text-[#a9afc6] hover:text-[#eef1ff]",
            open && "text-brand-accent",
          )}
        >
          <Info aria-hidden className="size-3.5" />
        </button>
      </div>
      <div
        ref={infoRef}
        id={infoId}
        hidden={!open}
        className="mt-1.5 rounded-xl bg-[#0d0f14] p-3 text-xs leading-relaxed text-[#cfd3e6]"
      >
        <p>
          Игры у нас идут на Linux, а сделаны обычно для Windows. ProtonDB —
          сайт, где игроки отмечают, как игра работает на Linux. Это их оценка,
          не гарантия.
        </p>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          {PROTON_OPTIONS.filter(
            (option): option is { value: ProtonTier; label: string } =>
              option.value !== "any",
          ).map(({ value, label }) => (
            <div key={value} className="contents">
              <dt className="font-semibold text-[#eef1ff]">{label}</dt>
              <dd>{tierLabel[value].toLowerCase()}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
