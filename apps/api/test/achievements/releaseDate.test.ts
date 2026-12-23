import { describe, expect, it } from "bun:test";
import { dayOf, dayStart } from "../../src/achievements/localTime";
import { releaseDate } from "../../src/achievements/releaseDate";

describe("дата выхода из Steam", () => {
  it.each([
    ["3 авг. 2023 г.", 2023, 8, 3],
    ["24 фев. 2017 г.", 2017, 2, 24],
    ["24 мая 2020 г.", 2020, 5, 24],
    ["19 дек. 2014 г.", 2014, 12, 19],
    ["12 окт. 2012 г.", 2012, 10, 12],
    ["1 мар. 1999 г.", 1999, 3, 1],
    ["20 июн. 2022 г.", 2022, 6, 20],
    ["7 июл. 2021 г.", 2021, 7, 7],
  ] as const)("%s", (text, year, month, day) => {
    expect(releaseDate(text)).toEqual({
      year,
      day: dayOf(dayStart(year, month, day)),
    });
  });

  it("без дня остаётся только год", () => {
    expect(releaseDate("окт. 2024")).toEqual({ year: 2024, day: null });
    expect(releaseDate("2024")).toEqual({ year: 2024, day: null });
  });

  it("слова вместо даты — нет даты", () => {
    expect(releaseDate("Скоро выйдет")).toBeNull();
    expect(releaseDate("")).toBeNull();
    expect(releaseDate(null)).toBeNull();
  });
});
