import { describe, expect, it } from "bun:test";
import { AppRpcs } from "../src";
import { achievementIds, achievementSections } from "../src/literals";

describe("achievements", () => {
  it("в первом заходе 114 ачивок без повторов", () => {
    expect(achievementIds).toHaveLength(114);
    expect(new Set(achievementIds).size).toBe(114);
  });

  it("разделов одиннадцать", () => {
    expect(new Set(achievementSections).size).toBe(11);
  });

  it("методы входят в общий контракт", () => {
    const methods = [...AppRpcs.requests.keys()].filter((name) =>
      name.startsWith("achievements."),
    );
    expect(methods.toSorted()).toEqual([
      "achievements.list",
      "achievements.open",
      "achievements.watchUnopened",
    ]);
  });
});
