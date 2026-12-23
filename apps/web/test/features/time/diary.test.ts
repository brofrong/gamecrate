import { describe, expect, it } from "bun:test";
import type { PlayerPlan, TimeSummary } from "@cg/rpc";
import {
  activityText,
  calendarWeeks,
  comparison,
  dayLevel,
  planForecast,
  styleFacts,
  toDiary,
} from "../../../src/features/time/diary";

/** Местное время декабря 2026: тесты не зависят от часового пояса машины. */
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute);

const session = (
  id: string,
  appId: number,
  start: Date,
  minutes: number,
): TimeSummary["sessions"][number] => ({
  sessionId: id,
  appId,
  name: appId === 1 ? "Terraria" : "Hades",
  startedAt: start.toISOString(),
  endedAt: new Date(
    start.getTime() + Math.max(minutes, 0.5) * 60_000,
  ).toISOString(),
  minutes,
});

const summaryOf = (
  sessions: TimeSummary["sessions"],
  patch: Partial<TimeSummary> = {},
): TimeSummary => ({
  month: "2026-12",
  totalMinutes: sessions.reduce((sum, s) => sum + s.minutes, 0),
  previousMinutes: 0,
  sessionCount: sessions.length,
  byGame: [],
  sessions: [...sessions].sort((a, b) =>
    b.startedAt.localeCompare(a.startedAt),
  ),
  ...patch,
});

describe("toDiary", () => {
  it("склеивает перезапуски одной игры и прячет запуски короче минуты", () => {
    const diary = toDiary(
      summaryOf([
        session("a", 1, at(5, 20), 40),
        session("b", 1, at(5, 20, 41), 0),
        session("c", 1, at(5, 20, 50), 30),
        session("d", 1, at(5, 23), 20),
        session("e", 2, at(5, 23, 25), 10),
      ]),
    );
    expect(
      diary.visits.map((v) => [v.key, v.name, v.minutes, v.launches]),
    ).toEqual([
      ["e", "Hades", 10, 1],
      ["d", "Terraria", 20, 1],
      ["a", "Terraria", 70, 2],
    ]);
    expect(diary.shortLaunches).toBe(1);
    expect([...diary.minutesByDay]).toEqual([[5, 100]]);
  });

  it("заход через полночь относится ко дню начала", () => {
    const diary = toDiary(summaryOf([session("a", 1, at(5, 23, 30), 90)]));
    expect([...diary.minutesByDay]).toEqual([[5, 90]]);
  });
});

describe("activityText", () => {
  it("склоняет дни и сессии", () => {
    expect(
      activityText(toDiary(summaryOf([session("a", 1, at(5, 20), 40)]))),
    ).toBe("1 день с игрой · 1 сессия");
  });
});

describe("comparison", () => {
  const now = at(23, 12);
  const compare = (total: number, previous: number, when = now) =>
    comparison(
      summaryOf([], { totalMinutes: total, previousMinutes: previous }),
      when,
    );

  it("текущий месяц — к этому же дню прошлого", () => {
    expect(compare(300, 120)).toEqual({
      trend: "up",
      text: "на 3 ч больше, чем к этому дню в ноябре",
    });
    expect(compare(120, 300)?.trend).toBe("down");
  });

  it("прошедший месяц — со всем предыдущим", () => {
    expect(compare(300, 120, new Date(2027, 0, 2))?.text).toBe(
      "на 3 ч больше, чем в ноябре",
    );
  });

  it("январь сравнивается с декабрём", () => {
    const january = summaryOf([], {
      month: "2027-01",
      totalMinutes: 60,
      previousMinutes: 120,
    });
    expect(comparison(january, new Date(2027, 5, 1))?.text).toBe(
      "на 1 ч меньше, чем в декабре",
    );
  });

  it("мелкая разница — почти столько же; прошлый месяц пуст — сравнения нет", () => {
    expect(compare(125, 120)).toEqual({
      trend: "same",
      text: "почти столько же, сколько к этому дню в ноябре",
    });
    expect(compare(125, 0)).toBeNull();
  });
});

describe("calendarWeeks", () => {
  it("недели с понедельника, пустые клетки по краям", () => {
    const weeks = calendarWeeks("2026-12");
    expect(weeks).toHaveLength(5);
    expect(weeks[0]).toEqual([null, 1, 2, 3, 4, 5, 6]);
    expect(weeks[4]).toEqual([28, 29, 30, 31, null, null, null]);
  });

  it("яркость растёт со временем", () => {
    expect([0, 1, 30, 90, 180].map(dayLevel)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("styleFacts", () => {
  it("при малом числе сессий молчит", () => {
    const few = [1, 2, 3].map((d) => session(`s${d}`, 1, at(d, 20), 60));
    expect(styleFacts(toDiary(summaryOf(few)), "2026-12")).toEqual([]);
  });

  it("время суток, будни, самый долгий заход и день", () => {
    // 7–10 декабря 2026 — понедельник–четверг.
    const facts = styleFacts(
      toDiary(
        summaryOf([
          session("a", 1, at(7, 19), 60),
          session("b", 1, at(8, 20), 192),
          session("c", 2, at(9, 21), 30),
          session("d", 2, at(10, 9), 30),
        ]),
      ),
      "2026-12",
    );
    expect(facts.map((f) => f.value)).toEqual([
      "Вечером",
      "Будни",
      "3 ч 12 м, Terraria",
      "8 декабря, 3 ч 12 м",
    ]);
  });
});

describe("planForecast", () => {
  const plan = (
    remainingMinutes: number | null,
    nextRefillAt: string | null = null,
  ): PlayerPlan => ({
    tariff: {
      id: "t",
      name: "Базовый",
      priceRub: null,
      queuePriority: 0,
      monthlyMinutes: 1200,
      rollover: false,
      maxResolution: "1080p",
      maxBitrateMbps: 20,
      maxSessionMinutes: null,
    },
    remainingMinutes,
    grantEndsAt: null,
    nextRefillAt,
    tariffs: [],
    hourPacks: [],
  });
  // 600 минут за 10 дней — час в день.
  const now = at(10, 12);
  const diary = toDiary(
    summaryOf([2, 5, 8].map((d) => session(`s${d}`, 1, at(d, 18), 200))),
  );

  it("считает дни по темпу месяца", () => {
    expect(planForecast(plan(300), diary, now)).toBe(
      "В таком темпе хватит примерно на 5 дней",
    );
  });

  it("пополнение раньше — хватит до него", () => {
    expect(planForecast(plan(300, at(14, 0).toISOString()), diary, now)).toBe(
      "В таком темпе хватит до пополнения",
    );
  });

  it("безлимит, пустой остаток и мало дней — без прогноза", () => {
    expect(planForecast(plan(null), diary, now)).toBeNull();
    expect(planForecast(plan(0), diary, now)).toBeNull();
    const twoDays = toDiary(
      summaryOf([2, 5].map((d) => session(`s${d}`, 1, at(d, 18), 200))),
    );
    expect(planForecast(plan(300), twoDays, now)).toBeNull();
  });
});
