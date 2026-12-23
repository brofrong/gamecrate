import { describe, expect, it } from "bun:test";
import {
  dateOf,
  dayOf,
  dayStart,
  HOUR,
  MINUTE,
  msOfDay,
  overlapMs,
  safeTimeZone,
  toLocalMs,
  weekday,
  weekOf,
} from "../../src/achievements/localTime";

const local = (iso: string, zone: string) =>
  new Date(toLocalMs(new Date(iso), zone)).toISOString().slice(0, 16);

describe("местное время", () => {
  it("переводит в пояс игрока", () => {
    expect(local("2026-12-23T22:30:00Z", "Europe/Moscow")).toBe(
      "2026-12-24T01:30",
    );
    expect(local("2026-12-23T22:30:00Z", "Asia/Vladivostok")).toBe(
      "2026-12-24T08:30",
    );
  });

  it("помнит перевод часов", () => {
    expect(local("2027-01-15T12:00:00Z", "America/New_York")).toBe(
      "2027-01-15T07:00",
    );
    expect(local("2027-07-15T12:00:00Z", "America/New_York")).toBe(
      "2027-07-15T08:00",
    );
  });

  it("неизвестный пояс — Москва", () => {
    expect(safeTimeZone("Mars/Olympus")).toBe("Europe/Moscow");
    expect(safeTimeZone("")).toBe("Europe/Moscow");
    expect(safeTimeZone(null)).toBe("Europe/Moscow");
    expect(safeTimeZone("Asia/Tokyo")).toBe("Asia/Tokyo");
  });

  it("день, дата, час и день недели", () => {
    const at = dayStart(2026, 12, 23) + 13 * HOUR + 37 * MINUTE;
    expect(dateOf(at)).toEqual({ year: 2026, month: 12, day: 23 });
    expect(msOfDay(at)).toBe(13 * HOUR + 37 * MINUTE);
    expect(weekday(at)).toBe(3);
    expect(weekday(dayStart(2026, 12, 27))).toBe(7);
    expect(dayOf(at) - dayOf(dayStart(2026, 12, 22))).toBe(1);
  });

  it("неделя начинается с понедельника", () => {
    const monday = dayStart(2026, 12, 21);
    expect(weekOf(monday)).toBe(weekOf(dayStart(2026, 12, 27)));
    expect(weekOf(monday)).toBe(weekOf(dayStart(2026, 12, 20)) + 1);
  });

  it("пересечение отрезков", () => {
    expect(overlapMs(0, 10, 5, 20)).toBe(5);
    expect(overlapMs(0, 10, 10, 20)).toBe(0);
    expect(overlapMs(0, 10, 20, 30)).toBe(0);
  });
});
