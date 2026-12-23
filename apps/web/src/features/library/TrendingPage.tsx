// Витрина и ленты: топ GameCrate из наших сессий и три списка Steam. Список, которого нет
// (Steam ещё не ответил), не показываем.
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useEffect } from "react";
import { trendingAtom } from "@/features/library/rpc";
import { Shelf } from "@/features/library/trending/Shelf";
import { Spotlight } from "@/features/library/trending/Spotlight";
import { spotlightSlides } from "@/features/library/trending/slides";
import { TrendingCard } from "@/features/library/trending/TrendingCard";
import { useStalled } from "@/shared/lib/useStalled";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { Skeleton } from "@/shared/ui/skeleton";

/** Перезапрос `trendingAtom`, пока страница смонтирована. */
const TRENDING_REFRESH_MS = 30_000;

const shelves = [
  {
    list: "crate",
    title: "Топ-10 GameCrate",
    hint: "Что запускают у нас чаще всего",
    ranked: true,
  },
  {
    list: "newReleases",
    title: "Популярные новинки Steam",
    hint: "Недавно вышли и уже нравятся",
    ranked: false,
  },
  {
    list: "topSellers",
    title: "Лидеры продаж Steam",
    hint: "Что покупают в России на этой неделе",
    ranked: true,
  },
  {
    list: "mostPlayed",
    title: "Самые популярные в Steam",
    hint: "Во что играет весь мир",
    ranked: true,
  },
] as const;

function TrendingSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <Skeleton className="h-[400px] rounded-[22px] md:h-[440px]" />
      <Skeleton className="h-80 rounded-[20px]" />
    </div>
  );
}

export function TrendingPage() {
  const trending = useAtomValue(trendingAtom);
  const refresh = useAtomRefresh(trendingAtom);
  const [stalled, restartWait] = useStalled(AsyncResult.isInitial(trending));

  useEffect(() => {
    const timer = setInterval(() => refresh(), TRENDING_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const heading = (
    <h1 className="text-2xl font-bold text-[#eef1ff]">В тренде</h1>
  );
  if (!AsyncResult.isSuccess(trending))
    return (
      <>
        {heading}
        {AsyncResult.isFailure(trending) || stalled ? (
          <ServerUnreachable
            onRetry={() => {
              restartWait();
              refresh();
            }}
          />
        ) : (
          <TrendingSkeleton />
        )}
      </>
    );

  const view = trending.value;
  const slides = spotlightSlides(view);
  const empty = shelves.every(({ list }) => view[list].length === 0);

  return (
    <div className="flex flex-col gap-8">
      {heading}
      {empty && (
        <p className="text-sm text-[#8a90a8]">
          Пока тихо. Запусти что-нибудь первым
        </p>
      )}
      <Spotlight slides={slides} />
      {shelves.map(({ list, title, hint, ranked }) =>
        view[list].length === 0 ? null : (
          <Shelf key={list} title={title} hint={hint}>
            {view[list].map((entry, index) => (
              <TrendingCard
                key={entry.appId}
                entry={entry}
                poster={list === "crate"}
                {...(ranked ? { rank: index + 1 } : {})}
              />
            ))}
          </Shelf>
        ),
      )}
    </div>
  );
}
