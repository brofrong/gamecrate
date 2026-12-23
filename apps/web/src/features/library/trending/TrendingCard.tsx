// Карточка ленты. Ссылка на магазин лежит рядом со ссылкой на страницу игры, а не внутри неё:
// вложенные `<a>` запрещены.
import { isEgsAppId, type TrendingEntry } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { headerUrl } from "@/features/library/GameCover";
import { Artwork } from "@/features/library/trending/Artwork";
import { BuyLink } from "@/features/library/trending/BuyLink";
import { ClipVideo, clipsAllowed } from "@/features/library/trending/ClipVideo";
import { Movement } from "@/features/library/trending/Movement";
import { statText } from "@/features/library/trending/stat";
import { cn } from "@/shared/lib/utils";

/** Курсор, который просто проезжает над лентой, ролики не качает. */
const HOVER_DELAY_MS = 250;

export function TrendingCard({
  entry,
  rank,
  poster = false,
}: {
  entry: TrendingEntry;
  /** Место в топе; нет — список без мест (новинки). */
  rank?: number;
  /** Вертикальная обложка с крупной цифрой места. */
  poster?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [clipOn, setClipOn] = useState(false);
  const clip = entry.store?.clip ?? null;

  useEffect(() => {
    if (!hovered || clip === null || !clipsAllowed()) return;
    const timer = setTimeout(() => setClipOn(true), HOVER_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setClipOn(false);
    };
  }, [hovered, clip]);

  const wideArt = [
    entry.store?.headerUrl,
    isEgsAppId(entry.appId) ? null : headerUrl(entry.appId),
  ];
  const tallArt = [entry.store?.capsuleUrl, entry.coverUrl];
  const live = entry.stat?._tag === "Crate" && entry.stat.playing > 0;

  return (
    <li
      className={cn(
        "flex shrink-0 snap-start flex-col gap-2",
        poster ? "w-[200px] md:w-[232px]" : "w-[250px] md:w-[290px]",
      )}
    >
      <Link
        to="/app/game/$appId"
        params={{ appId: entry.appId }}
        aria-label={`Игра: ${entry.name}`}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        className="group relative block rounded-[14px] outline-none focus-visible:ring-2 focus-visible:ring-brand-accent"
      >
        {poster && rank !== undefined && (
          // `paint-order`: у цифр Inter контуры внутри пересекаются — заливка поверх их прячет.
          <span
            aria-hidden
            className="pointer-events-none absolute bottom-[-0.12em] left-0 z-10 text-[112px] leading-none font-black tracking-[-0.08em] text-[#0d0f14] transition duration-300 [-webkit-text-stroke:6px_var(--brand-accent)] [paint-order:stroke_fill] group-hover:text-brand-accent md:text-[136px]"
          >
            {rank}
          </span>
        )}
        <div
          className={cn(
            "relative overflow-hidden rounded-[14px] bg-[#1a1d26] ring-1 ring-white/5 transition duration-300 group-hover:ring-white/25 motion-safe:group-hover:-translate-y-1",
            poster ? "ml-[22%] aspect-[2/3]" : "aspect-[460/215]",
          )}
        >
          <Artwork
            sources={
              poster ? [...tallArt, ...wideArt] : [...wideArt, ...tallArt]
            }
            name={entry.name}
            className={cn(
              "transition duration-500 motion-safe:group-hover:scale-105",
              entry.risk !== undefined && "opacity-60 saturate-50",
            )}
          />
          {clipOn && clip !== null && <ClipVideo clip={clip} />}
          <div className="absolute inset-x-2 top-2 flex flex-wrap items-start justify-between gap-1">
            {!poster && rank !== undefined ? (
              <span className="rounded-full bg-black/70 px-2 py-0.5 text-xs font-bold text-white tabular-nums backdrop-blur-sm">
                {rank}
              </span>
            ) : (
              <span />
            )}
            <Movement value={entry.movement} />
          </div>
        </div>
      </Link>
      <div className={cn("flex flex-col gap-1.5", poster && "ml-[22%]")}>
        <h3
          className="truncate text-sm font-semibold text-[#eef1ff]"
          title={entry.name}
        >
          {entry.name}
        </h3>
        <div
          className={cn(
            "flex min-h-6 gap-x-2 gap-y-1.5",
            poster
              ? "flex-col items-start"
              : "flex-wrap items-center justify-between",
          )}
        >
          {entry.stat !== null && (
            <span
              className={cn(
                "flex items-center gap-1.5 text-xs text-[#aab0c6]",
                live && "text-brand-ok",
              )}
            >
              {live && (
                <span
                  aria-hidden
                  className="size-1.5 rounded-full bg-brand-ok motion-safe:animate-pulse"
                />
              )}
              {statText(entry.stat)}
            </span>
          )}
          <BuyLink entry={entry} />
        </div>
      </div>
    </li>
  );
}
