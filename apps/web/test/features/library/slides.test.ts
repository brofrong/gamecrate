import { describe, expect, it } from "bun:test";
import type { TrendingEntry } from "@cg/rpc";
import { spotlightSlides } from "../../../src/features/library/trending/slides";

const entry = (
  appId: number,
  discountPercent = 0,
  patch: Partial<TrendingEntry> = {},
): TrendingEntry => ({
  appId,
  name: `G${appId}`,
  coverUrl: "",
  cloud: { _tag: "Missing" },
  inLibrary: false,
  stat: null,
  store: {
    capsuleUrl: null,
    headerUrl: null,
    heroUrl: null,
    shortDescription: "",
    price: { _tag: "Paid", text: "1 ₽", fullText: null, discountPercent },
    reviewPercent: null,
    clip: null,
  },
  ...patch,
});

describe("spotlightSlides", () => {
  it("по игре из каждого списка, без повторов и рискованных", () => {
    const slides = spotlightSlides({
      crate: [entry(1)],
      newReleases: [entry(1), entry(2)],
      topSellers: [entry(3, 10), entry(4, 90)],
      mostPlayed: [entry(5, 95, { risk: { _tag: "Borked" } }), entry(6)],
    });
    expect(slides.map((slide) => slide.entry.appId)).toEqual([1, 2, 3, 4, 6]);
  });

  it("нет скидок и части списков — слайдов меньше", () => {
    const slides = spotlightSlides({
      crate: [],
      newReleases: [],
      topSellers: [entry(3)],
      mostPlayed: [],
    });
    expect(slides.map((slide) => slide.label)).toEqual(["Лидер продаж Steam"]);
  });
});
