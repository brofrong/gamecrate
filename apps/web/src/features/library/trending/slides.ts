import type { TrendingEntry, TrendingView } from "@cg/rpc";

export type Slide = { readonly label: string; readonly entry: TrendingEntry };

const discount = (entry: TrendingEntry) =>
  entry.store?.price?._tag === "Paid" ? entry.store.price.discountPercent : 0;

/**
 * Слайды витрины: первая подходящая игра каждого списка, без повторов. Игру, которая у нас
 * скорее всего не заработает, крупно не рекламируем.
 */
export function spotlightSlides(view: TrendingView): ReadonlyArray<Slide> {
  const bestDeals = [
    ...view.topSellers,
    ...view.mostPlayed,
    ...view.newReleases,
  ]
    .filter((entry) => discount(entry) > 0)
    .toSorted((a, b) => discount(b) - discount(a));
  const sources = [
    ["Чаще всего запускают в GameCrate", view.crate],
    ["Популярная новинка", view.newReleases],
    ["Лидер продаж Steam", view.topSellers],
    ["Самая большая скидка", bestDeals],
    ["Играет весь Steam", view.mostPlayed],
  ] as const;

  const slides: Array<Slide> = [];
  for (const [label, entries] of sources) {
    const entry = entries.find(
      (candidate) =>
        candidate.risk === undefined &&
        slides.every((slide) => slide.entry.appId !== candidate.appId),
    );
    if (entry !== undefined) slides.push({ label, entry });
  }
  return slides;
}
