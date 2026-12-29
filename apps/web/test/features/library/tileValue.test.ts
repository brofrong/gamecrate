// Значение плитки — одно короткое слово/число и его тон; поле `percent` — только для полосы
// прогресса установки.
import { describe, expect, it } from "bun:test";
import {
  coverUrls,
  headerUrls,
  heroUrls,
} from "../../../src/shared/lib/gameHero";
import { tileValue } from "../../../src/features/library/tileValue";

const ready = { _tag: "Ready" } as const;
const missing = { _tag: "Missing" } as const;

describe("tileValue", () => {
  it("установлена, играл → часы, muted", () =>
    expect(tileValue({ cloud: ready, playtimeMinutes: 2460 }, false)).toEqual({
      text: "41 ч",
      tone: "muted",
      percent: null,
    }));

  it("установлена, не играл → готова, ok", () =>
    expect(tileValue({ cloud: ready, playtimeMinutes: 0 }, false)).toEqual({
      text: "готова",
      tone: "ok",
      percent: null,
    }));

  it("качается с процентом → 42 %, warn, percent", () =>
    expect(
      tileValue({ cloud: { _tag: "Installing", percent: 42 } }, false),
    ).toEqual({ text: "42 %", tone: "warn", percent: 42 }));

  it("качается без процента → качается, warn", () =>
    expect(
      tileValue({ cloud: { _tag: "Installing", percent: null } }, false),
    ).toEqual({ text: "качается", tone: "warn", percent: null }));

  // Секция «Нужна установка» и кнопка «Установить» уже говорят это — на плитке пусто,
  // иначе на телефоне слово съедает название.
  it("не установлена → пусто", () =>
    expect(tileValue({ cloud: missing, playtimeMinutes: 900 }, false)).toEqual({
      text: "",
      tone: "muted",
      percent: null,
    }));

  it("dimmed перекрывает статус", () =>
    expect(tileValue({ cloud: ready, playtimeMinutes: 900 }, true)).toEqual({
      text: "нужен вход в Steam",
      tone: "muted",
      percent: null,
    }));
});

describe("own games", () => {
  it("own tile says бесплатно, not нужен вход в Steam", () => {
    const own = { appId: 1900000001, cloud: ready, playtimeMinutes: 900 };
    const free = { text: "бесплатно", tone: "ok", percent: null } as const;
    expect(tileValue(own, false)).toEqual(free);
    expect(tileValue(own, true)).toEqual(free);
    // Steam-игра с тем же статусом — обычная подпись.
    expect(tileValue({ ...own, appId: 620 }, true).text).toBe(
      "нужен вход в Steam",
    );
  });

  it("own game covers come from /own-games", () => {
    expect(headerUrls(1900000001)).toEqual([
      "/own-games/1900000001/header.jpg",
    ]);
    expect(heroUrls(1900000001)).toEqual(["/own-games/1900000001/hero.jpg"]);
    expect(coverUrls(1900000001)).toEqual(["/own-games/1900000001/cover.jpg"]);
  });

  it("Steam-игра: CDN, запасной — адрес с хешем через api; у EGS адресов нет", () => {
    const cdn = "https://cdn.cloudflare.steamstatic.com/steam/apps/620";
    expect(headerUrls(620)).toEqual([
      `${cdn}/header.jpg`,
      "/steam-art/620/header.jpg",
    ]);
    expect(heroUrls(620)).toEqual([
      `${cdn}/library_hero.jpg`,
      "/steam-art/620/hero.jpg",
    ]);
    expect(coverUrls(620)).toEqual([
      `${cdn}/library_600x900.jpg`,
      "/steam-art/620/cover.jpg",
    ]);
    expect(headerUrls(1800000001)).toEqual([]);
  });
});
