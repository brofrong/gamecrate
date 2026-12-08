// Чистая логика вкладки «Логи» (`logsSearch.ts`) — без React, без моков `rpc.ts`.
import { describe, expect, it } from "bun:test";
import type { AdminLogLine } from "@cg/rpc";
import {
  LOGS_LINK_MARGIN_MS,
  logsLink,
  mergeLines,
  parseLogsSearch,
  toQuery,
} from "../src/components/admin/logsSearch";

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
});
