// Витрина над лентами. Следующий слайд включает конец CSS-анимации полоски, а не таймер:
// пауза при наведении и «меньше движения» работают сами, и полоска не расходится со сменой.
// Паузу ставит `:focus-visible`, а не любой фокус: после клика мышью он остаётся на кнопке.
import { isEgsAppId } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ThumbsUp } from "lucide-react";
import { useState } from "react";
import { useWanted } from "@/features/achievements";
import { Artwork } from "@/shared/ui/Artwork";
import { canBuy } from "@/features/library/trending/BuyLink";
import { ClipVideo, clipsAllowed } from "@/features/library/trending/ClipVideo";
import type { Slide } from "@/features/library/trending/slides";
import { statText } from "@/features/library/trending/stat";
import { headerUrls, heroUrls, storeUrl } from "@/shared/lib/gameHero";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";

export function Spotlight({ slides }: { slides: ReadonlyArray<Slide> }) {
  // Игра, а не номер: опрос раз в 30 секунд может поменять состав слайдов.
  const [currentId, setCurrentId] = useState<number | null>(null);
  const wanted = useWanted();
  const [withClips] = useState(clipsAllowed);
  const found = slides.findIndex((slide) => slide.entry.appId === currentId);
  const index = found === -1 ? 0 : found;
  const slide = slides[index];
  if (slide === undefined) return null;

  const { entry, label } = slide;
  const { store } = entry;
  const price = store?.price ?? null;
  const next = () =>
    setCurrentId(slides[(index + 1) % slides.length]?.entry.appId ?? null);

  return (
    <section
      aria-label="Главное в тренде"
      className="group/spot relative isolate flex min-h-[400px] flex-col justify-end overflow-hidden rounded-[22px] bg-[#1a1d26] md:min-h-[440px]"
    >
      <div
        key={entry.appId}
        className="absolute inset-0 -z-10 motion-safe:animate-in motion-safe:duration-700 motion-safe:fade-in"
      >
        <Artwork
          sources={[
            store?.heroUrl,
            ...heroUrls(entry.appId),
            store?.headerUrl,
            ...headerUrls(entry.appId),
            isEgsAppId(entry.appId) ? entry.coverUrl : null,
          ]}
          name={entry.name}
        />
        {withClips && store?.clip != null && (
          // Ролик всего 854 px шириной: на весь экран он мыльный, поэтому справа и с растушёвкой.
          <div className="absolute inset-y-0 right-0 w-2/3 [mask-image:linear-gradient(to_right,transparent,black_45%)]">
            <ClipVideo clip={store.clip} />
          </div>
        )}
        <div
          aria-hidden
          className="absolute inset-0 bg-gradient-to-t from-[#0d0f14] via-[#0d0f14]/75 to-transparent md:bg-gradient-to-r md:from-[#0d0f14]/95 md:via-[#0d0f14]/55"
        />
      </div>

      <div
        key={`text-${entry.appId}`}
        className="flex max-w-xl flex-col items-start gap-3 p-5 motion-safe:animate-in motion-safe:duration-500 motion-safe:fade-in motion-safe:slide-in-from-bottom-3 md:p-9"
      >
        <p className="text-sm font-semibold text-brand-accent">{label}</p>
        <h2 className="text-3xl leading-tight font-extrabold text-balance text-white md:text-5xl">
          {entry.name}
        </h2>
        {store !== null && store.shortDescription !== "" && (
          <p className="line-clamp-2 text-sm text-[#cfd3e6] md:line-clamp-3 md:text-base">
            {store.shortDescription}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[#cfd3e6]">
          {entry.stat !== null && <span>{statText(entry.stat)}</span>}
          {store?.reviewPercent != null && (
            <span className="flex items-center gap-1.5">
              <ThumbsUp aria-hidden className="size-4" />
              {store.reviewPercent}% хвалят
            </span>
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          {canBuy(entry) && price !== null && (
            <Button asChild size="lg">
              <a
                href={storeUrl(entry.appId)}
                target="_blank"
                rel="noreferrer"
                onClick={
                  price._tag === "Free" ? undefined : () => wanted(entry.appId)
                }
              >
                {price._tag === "Free"
                  ? "Забрать бесплатно в Steam"
                  : `Купить в Steam за ${price.text}`}
                <ArrowUpRight />
              </a>
            </Button>
          )}
          <Button
            asChild
            size="lg"
            variant={canBuy(entry) ? "secondary" : "default"}
          >
            <Link to="/app/game/$appId" params={{ appId: entry.appId }}>
              {entry.inLibrary ? "Перейти к игре" : "Подробнее"}
            </Link>
          </Button>
          {canBuy(entry) &&
            price?._tag === "Paid" &&
            price.fullText !== null && (
              <span className="text-sm text-[#cfd3e6]">
                <span className="font-bold text-brand-ok">
                  −{price.discountPercent}%
                </span>{" "}
                <s>{price.fullText}</s>
              </span>
            )}
        </div>
      </div>

      {slides.length > 1 && (
        <div className="flex gap-2 px-5 pb-4 md:px-9 md:pb-6">
          {slides.map((other, i) => (
            <button
              key={other.entry.appId}
              type="button"
              aria-label={`${other.label}: ${other.entry.name}`}
              aria-current={i === index}
              onClick={() => setCurrentId(other.entry.appId)}
              className="flex h-6 w-10 items-center rounded outline-none focus-visible:ring-2 focus-visible:ring-brand-accent md:w-14"
            >
              <span
                className={cn(
                  "h-1 w-full overflow-hidden rounded-full",
                  i === index ? "bg-white/50" : "bg-white/25",
                )}
              >
                {i === index && (
                  <span
                    key={entry.appId}
                    data-testid="spotlight-progress"
                    onAnimationEnd={next}
                    className={cn(
                      "block h-full w-0 animate-[gc-fill_9s_linear_forwards] rounded-full bg-white",
                      "group-has-[:focus-visible]/spot:[animation-play-state:paused] group-hover/spot:[animation-play-state:paused]",
                      "motion-reduce:w-full motion-reduce:animate-none",
                    )}
                  />
                )}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
