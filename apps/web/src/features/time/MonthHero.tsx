import { isEgsAppId, type TimeSummary } from "@cg/rpc";
import { Share2, TrendingDown, TrendingUp } from "lucide-react";
import type { Comparison } from "@/features/time/diary";
import { formatMinutes } from "@/shared/lib/formatTime";
import { headerUrl, heroUrl } from "@/shared/lib/gameHero";
import { cn } from "@/shared/lib/utils";
import { Artwork } from "@/shared/ui/Artwork";
import { Button } from "@/shared/ui/button";

export function MonthHero({
  topGame,
  totalMinutes,
  activity,
  compared,
  onShare,
}: {
  topGame: TimeSummary["byGame"][number];
  totalMinutes: number;
  activity: string;
  compared: Comparison | null;
  onShare: () => void;
}) {
  return (
    <section
      aria-label="Итоги месяца"
      className="relative isolate flex min-h-[320px] flex-col justify-end gap-2 overflow-hidden rounded-[22px] bg-[#1a1d26] p-5 md:min-h-[360px] md:p-9"
    >
      <div
        key={topGame.appId}
        className="absolute inset-0 -z-10 motion-safe:animate-in motion-safe:duration-700 motion-safe:fade-in"
      >
        <Artwork
          sources={[
            heroUrl(topGame.appId),
            isEgsAppId(topGame.appId)
              ? topGame.coverUrl
              : headerUrl(topGame.appId),
          ]}
          name={topGame.name}
        />
        <div
          aria-hidden
          className="absolute inset-0 bg-gradient-to-t from-[#0d0f14] via-[#0d0f14]/75 to-[#0d0f14]/10 md:bg-gradient-to-r md:from-[#0d0f14]/95 md:via-[#0d0f14]/55 md:to-transparent"
        />
      </div>

      <p className="text-sm font-semibold text-brand-accent">
        Главная игра месяца: {topGame.name}
      </p>
      <p className="text-6xl leading-none font-extrabold tracking-tight text-white tabular-nums md:text-8xl">
        {formatMinutes(totalMinutes)}
      </p>
      <p className="mt-1 text-base text-[#cfd3e6]">{activity}</p>
      {compared !== null && (
        <p
          className={cn(
            "flex items-center gap-1.5 text-sm text-[#cfd3e6]",
            compared.trend === "up" && "text-brand-ok",
          )}
        >
          {compared.trend === "up" && (
            <TrendingUp aria-hidden className="size-4 shrink-0" />
          )}
          {compared.trend === "down" && (
            <TrendingDown aria-hidden className="size-4 shrink-0" />
          )}
          {compared.text}
        </p>
      )}
      <Button
        size="lg"
        variant="secondary"
        className="mt-3 self-start"
        onClick={onShare}
      >
        <Share2 />
        Поделиться месяцем
      </Button>
    </section>
  );
}
