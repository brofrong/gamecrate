import { describe, expect, it } from "bun:test";
import { achievementIds } from "@cg/rpc";
import { art } from "../../../src/features/achievements/art";

const all = Object.entries(art);

describe("рисунки ачивок", () => {
  it("есть у каждой, лишних нет", () => {
    expect(Object.keys(art).toSorted()).toEqual([...achievementIds].toSorted());
  });

  it("все разные", () => {
    expect(new Set(all.map(([, { o }]) => o)).size).toBe(all.length);
  });

  it("без id, ссылок и скриптов: на странице их больше сотни сразу", () => {
    for (const [id, { bg, o }] of all)
      expect([
        id,
        /\bid=|url\(|href|<script|\son\w+=|undefined|NaN/.test(bg.join("") + o),
      ]).toEqual([id, false]);
  });
});
