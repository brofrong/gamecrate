// `billedHours` — число часовых интервалов, которых касается отрезок
// (оценка расхода облака Selectel в админке, тариф по часам).
import { describe, expect, it } from "bun:test";
import { billedHours } from "../../src/runtime/cloudBilling";

describe("billedHours", () => {
  it("13:55–14:05 touches two clock hours", () => {
    expect(
      billedHours(
        new Date("2026-12-02T13:55:00Z"),
        new Date("2026-12-02T14:05:00Z"),
      ),
    ).toBe(2);
  });

  it("13:05–13:50 touches one clock hour", () => {
    expect(
      billedHours(
        new Date("2026-12-02T13:05:00Z"),
        new Date("2026-12-02T13:50:00Z"),
      ),
    ).toBe(1);
  });

  it("zero-length segment touches nothing", () => {
    const t = new Date("2026-12-02T13:30:00Z");
    expect(billedHours(t, t)).toBe(0);
  });

  it("end before start touches nothing", () => {
    expect(
      billedHours(
        new Date("2026-12-02T13:30:00Z"),
        new Date("2026-12-02T13:00:00Z"),
      ),
    ).toBe(0);
  });

  it("segment ending exactly on an hour boundary (13:00–14:00) touches one hour", () => {
    expect(
      billedHours(
        new Date("2026-12-02T13:00:00Z"),
        new Date("2026-12-02T14:00:00Z"),
      ),
    ).toBe(1);
  });
});
