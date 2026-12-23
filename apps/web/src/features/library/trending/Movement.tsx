import type { TrendingEntry } from "@cg/rpc";
import { TrendingDown, TrendingUp } from "lucide-react";
import { pluralize } from "@/shared/lib/plural";
import { cn } from "@/shared/lib/utils";

const chip =
  "inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-xs font-bold tabular-nums backdrop-blur-sm";

/** Сдвиг за неделю; место не изменилось или сравнивать не с чем — ничего. */
export function Movement({ value }: { value: TrendingEntry["movement"] }) {
  if (value === undefined || value === 0) return null;
  if (value === null)
    return <span className={cn(chip, "text-brand-accent")}>Новое в топе</span>;
  const places = Math.abs(value);
  const up = value > 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span
      role="img"
      aria-label={`${up ? "Выше" : "Ниже"} на ${places} ${pluralize(places, "место", "места", "мест")} за неделю`}
      className={cn(chip, up ? "text-brand-ok" : "text-[#ff8a8a]")}
    >
      <Icon aria-hidden className="size-3.5" />
      {places}
    </span>
  );
}
