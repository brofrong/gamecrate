import { isEgsAppId, isOwnAppId, type TrendingEntry } from "@cg/rpc";
import { useWanted } from "@/features/achievements";
import { ArrowUpRight } from "lucide-react";
import { storeUrl } from "@/shared/lib/gameHero";

/** Покупать есть что: игра из Steam, у игрока её нет, она продаётся и должна заработать. */
export const canBuy = (
  entry: Pick<TrendingEntry, "appId" | "inLibrary" | "risk" | "store">,
): boolean =>
  !entry.inLibrary &&
  !isEgsAppId(entry.appId) &&
  !isOwnAppId(entry.appId) &&
  entry.risk === undefined &&
  entry.store?.price != null;

/** Цена-ссылка на магазин; покупать нечего — почему. */
export function BuyLink({ entry }: { entry: TrendingEntry }) {
  const wanted = useWanted();
  if (entry.risk !== undefined)
    return (
      <span className="shrink-0 text-xs font-medium text-brand-warn">
        вряд ли заработает
      </span>
    );
  if (entry.inLibrary)
    return (
      <span className="shrink-0 text-xs font-medium text-brand-ok">
        {isOwnAppId(entry.appId) ? "бесплатно" : "есть у тебя"}
      </span>
    );
  const price = entry.store?.price;
  if (!canBuy(entry) || price == null) return null;
  const free = price._tag === "Free";
  return (
    <a
      href={storeUrl(entry.appId)}
      target="_blank"
      rel="noreferrer"
      onClick={free ? undefined : () => wanted(entry.appId)}
      aria-label={
        free
          ? `Забрать бесплатно в Steam: ${entry.name}`
          : `Купить в Steam за ${price.text}: ${entry.name}`
      }
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 py-1 pr-2 pl-2.5 text-xs font-semibold text-[#eef1ff] tabular-nums outline-none transition hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-brand-accent"
    >
      {price._tag === "Paid" && price.discountPercent > 0 && (
        <span className="text-brand-ok">−{price.discountPercent}%</span>
      )}
      {free ? "Бесплатно" : price.text}
      <ArrowUpRight aria-hidden className="size-3.5 opacity-70" />
    </a>
  );
}
