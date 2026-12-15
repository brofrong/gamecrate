import { describe, expect, it } from "bun:test";
import {
  blobToBase64,
  fitSize,
  MAX_SIDE,
  stripDataUrl,
} from "../../../src/features/feedback/imageCompress";
import { feedbackBannerHiddenOn } from "../../../src/features/feedback/bannerPages";

describe("сжатие картинок отзыва", () => {
  it("вписывает большую сторону в лимит и не увеличивает мелкие", () => {
    expect(fitSize(3840, 2160, MAX_SIDE)).toEqual({ width: 1600, height: 900 });
    expect(fitSize(1080, 2400, MAX_SIDE)).toEqual({ width: 720, height: 1600 });
    expect(fitSize(800, 600, MAX_SIDE)).toEqual({ width: 800, height: 600 });
  });

  it("отрезает префикс data:", () => {
    expect(stripDataUrl("data:image/jpeg;base64,/9j/4AAQ")).toBe("/9j/4AAQ");
    expect(stripDataUrl("/9j/4AAQ")).toBe("/9j/4AAQ");
  });

  it("кодирует Blob в base64 без префикса", async () => {
    const base64 = await blobToBase64(new Blob([new Uint8Array([1, 2, 3])]));
    expect(base64).toBe("AQID");
  });
});

describe("плашка отзыва", () => {
  it("не показывается в плеере, у гостя, в админке и на входе", () => {
    for (const path of ["/session/abc", "/w/x1y2z3", "/admin", "/login"]) {
      expect(feedbackBannerHiddenOn(path)).toBe(true);
    }
    for (const path of ["/", "/app", "/app/game/10", "/profile"]) {
      expect(feedbackBannerHiddenOn(path)).toBe(false);
    }
  });
});
