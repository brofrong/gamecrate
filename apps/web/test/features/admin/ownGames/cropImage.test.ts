import { describe, expect, it } from "bun:test";
import { centerCrop } from "../../../../src/features/admin/ownGames/cropImage";

describe("centerCrop", () => {
  it("широкий кадр под обложку режется по бокам", () => {
    expect(centerCrop(4000, 3000, 600, 900)).toEqual({
      sx: 1000,
      sy: 0,
      sw: 2000,
      sh: 3000,
    });
  });

  it("квадрат под большую шапку режется сверху и снизу поровну", () => {
    const crop = centerCrop(1000, 1000, 1920, 620);
    expect(crop.sx).toBe(0);
    expect(crop.sw).toBe(1000);
    expect(crop.sh).toBeCloseTo(322.9, 1);
    expect(crop.sy).toBeCloseTo((1000 - crop.sh) / 2, 6);
    expect(crop.sy).toBeCloseTo(338.5, 1);
  });

  it("та же пропорция — без обрезки", () => {
    expect(centerCrop(1920, 1080, 1920, 1080)).toEqual({
      sx: 0,
      sy: 0,
      sw: 1920,
      sh: 1080,
    });
  });
});
