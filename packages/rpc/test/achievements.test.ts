import { describe, expect, it } from "bun:test";
import { AppRpcs } from "../src";
import { achievementIds, achievementSections } from "../src/literals";

describe("achievements", () => {
  it("133 ачивки без повторов", () => {
    expect(achievementIds).toHaveLength(133);
    expect(new Set(achievementIds).size).toBe(133);
  });

  it("разделов одиннадцать", () => {
    expect(new Set(achievementSections).size).toBe(11);
  });

  it("методы входят в общий контракт", () => {
    const methods = [...AppRpcs.requests.keys()].filter((name) =>
      name.startsWith("achievements."),
    );
    expect(methods.toSorted()).toEqual([
      "achievements.done",
      "achievements.list",
      "achievements.open",
      "achievements.playing",
      "achievements.wanted",
      "achievements.watchUnopened",
    ]);
  });
});
