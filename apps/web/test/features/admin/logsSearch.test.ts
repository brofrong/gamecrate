// Чистая логика вкладки «Логи» (`logsSearch.ts`) — без React, без моков `rpc.ts`.
import { describe, expect, it } from "bun:test";
import type { AdminLogLine } from "@cg/rpc";
import {
  capLines,
  LOGS_LINK_MARGIN_MS,
  logsLink,
  mergeLines,
  parseLogsSearch,
  toQuery,
} from "../../../src/features/admin/logsSearch";

describe("logsSearch", () => {
  it("logsLink adds 5 minute margins and omits to for live objects", () => {
    const start = new Date("2026-12-08T10:00:00.000Z");
    const end = new Date("2026-12-08T11:00:00.000Z");

    expect(logsLink({ worker: "w1" }, start, null)).toEqual({
      tab: "logs",
      worker: "w1",
      from: new Date(start.getTime() - LOGS_LINK_MARGIN_MS).toISOString(),
    });

    expect(logsLink({ session: "s1" }, start, end)).toEqual({
      tab: "logs",
      session: "s1",
      from: new Date(start.getTime() - LOGS_LINK_MARGIN_MS).toISOString(),
      to: new Date(end.getTime() + LOGS_LINK_MARGIN_MS).toISOString(),
    });

    // Строковые ISO на входе — так же, как `Date`.
    expect(logsLink({ cloud: "c1" }, start.toISOString(), null)).toEqual({
      tab: "logs",
      cloud: "c1",
      from: new Date(start.getTime() - LOGS_LINK_MARGIN_MS).toISOString(),
    });
  });

  it("toQuery defaults to the last hour", () => {
    const now = new Date("2026-12-08T12:00:00.000Z");

    expect(toQuery({}, now)).toEqual({
      from: new Date(now.getTime() - 3600_000).toISOString(),
      to: now.toISOString(),
    });

    expect(
      toQuery(
        {
          session: "s1",
          from: "2026-12-08T09:00:00.000Z",
          to: "2026-12-08T09:30:00.000Z",
        },
        now,
      ),
    ).toEqual({
      sessionId: "s1",
      from: "2026-12-08T09:00:00.000Z",
      to: "2026-12-08T09:30:00.000Z",
    });

    expect(
      toQuery({ source: "steam", level: "Warn", q: "crash" }, now),
    ).toEqual({
      from: new Date(now.getTime() - 3600_000).toISOString(),
      to: now.toISOString(),
      sources: ["steam"],
      minLevel: "Warn",
      text: "crash",
    });
  });

  it("parseLogsSearch drops unknown source and level", () => {
    expect(
      parseLogsSearch({ source: "agent", level: "Warn", worker: "w1" }),
    ).toEqual({ source: "agent", level: "Warn", worker: "w1" });

    expect(
      parseLogsSearch({
        source: "nope",
        level: "nope",
        q: 123,
        cloud: "c1",
        session: "",
      }),
    ).toEqual({ cloud: "c1" });
  });

  it("mergeLines dedupes by id and orders by at then id", () => {
    const line = (id: number, at: string): AdminLogLine => ({
      id,
      at,
      source: "agent",
      stream: null,
      level: "Info",
      message: `m${id}`,
      fields: null,
      workerId: null,
      sessionId: null,
      installJobId: null,
      cloudServer: null,
    });

    const a = [
      line(1, "2026-12-08T10:00:00.000Z"),
      line(3, "2026-12-08T10:00:02.000Z"),
    ];
    const b = [
      line(3, "2026-12-08T10:00:02.000Z"),
      line(2, "2026-12-08T10:00:01.000Z"),
    ];

    const merged = mergeLines(a, b);
    expect(merged.map((l) => l.id)).toEqual([1, 2, 3]);
    expect(merged).toHaveLength(3);
  });

  // Итоговое ревью, Important M7: вкладка, оставленная открытой с «следить» на
  // долго идущем объекте, не должна копить строки без предела — симулируем
  // несколько опросов, которые раз за разом домешивают новые строки через
  // `mergeLines`, и после каждого обрезаем через `capLines`.
  it("capLines keeps the list at or under the limit across repeated polls", () => {
    const line = (id: number): AdminLogLine => ({
      id,
      at: new Date(2026, 11, 8, 10, 0, id).toISOString(),
      source: "agent",
      stream: null,
      level: "Info",
      message: `m${id}`,
      fields: null,
      workerId: null,
      sessionId: null,
      installJobId: null,
      cloudServer: null,
    });

    let lines: AdminLogLine[] = [];
    let nextId = 1;
    for (let poll = 0; poll < 20; poll++) {
      const batch = Array.from({ length: 400 }, () => line(nextId++));
      lines = capLines(mergeLines(lines, batch), 5000);
      expect(lines.length).toBeLessThanOrEqual(5000);
    }
    // 20 * 400 = 8000 строк пришло, в памяти осталось ровно 5000 самых новых.
    expect(lines).toHaveLength(5000);
    expect(lines[0]!.id).toBe(nextId - 5000);
    expect(lines[lines.length - 1]!.id).toBe(nextId - 1);
  });

  it("capLines returns lines unchanged (as a copy) when under the limit", () => {
    const line = (id: number): AdminLogLine => ({
      id,
      at: new Date(2026, 11, 8, 10, 0, id).toISOString(),
      source: "agent",
      stream: null,
      level: "Info",
      message: `m${id}`,
      fields: null,
      workerId: null,
      sessionId: null,
      installJobId: null,
      cloudServer: null,
    });
    const lines = [line(1), line(2), line(3)];
    expect(capLines(lines, 5000)).toEqual(lines);
  });
});
