import { describe, expect, it } from "bun:test";
import {
  dayOf,
  dayStart,
  HOUR,
  MINUTE,
} from "../../src/achievements/localTime";
import {
  msByDay,
  playedDays,
  sessionPlays,
  touches,
} from "../../src/achievements/play";

const day = dayStart(2026, 12, 23);
const play = (
  sessionId: string,
  start: number,
  minutes: number,
  appId = 1,
) => ({
  sessionId,
  appId,
  start,
  end: start + minutes * MINUTE,
});

describe("отрезки игры", () => {
  it("складывает отрезки одной сессии и сортирует по началу", () => {
    const plays = [
      play("b", day + 10 * HOUR, 5),
      play("a", day + 2 * HOUR, 20),
      play("a", day + HOUR, 30),
    ];
    expect(sessionPlays(plays)).toEqual([
      {
        sessionId: "a",
        appId: 1,
        start: day + HOUR,
        end: day + 2 * HOUR + 20 * MINUTE,
        ms: 50 * MINUTE,
      },
      {
        sessionId: "b",
        appId: 1,
        start: day + 10 * HOUR,
        end: day + 10 * HOUR + 5 * MINUTE,
        ms: 5 * MINUTE,
      },
    ]);
  });

  it("режет отрезок полуночью", () => {
    const days = msByDay([play("a", day + 23 * HOUR + 30 * MINUTE, 90)]);
    expect([...days]).toEqual([
      [dayOf(day), 30 * MINUTE],
      [dayOf(day) + 1, 60 * MINUTE],
    ]);
  });

  it("день без минуты игры не считается", () => {
    expect(playedDays([play("a", day, 0.9)])).toEqual([]);
    expect(
      playedDays([play("a", day, 0.5), play("b", day + HOUR, 0.5)]),
    ).toEqual([dayOf(day)]);
  });

  it("окно задето, если в нём прошла минута", () => {
    const plays = [play("a", day + 3 * HOUR - 30_000, 1)];
    expect(touches(plays, day + 3 * HOUR, day + 5 * HOUR)).toBe(false);
    expect(
      touches(
        [play("a", day + 3 * HOUR - 30_000, 2)],
        day + 3 * HOUR,
        day + 5 * HOUR,
      ),
    ).toBe(true);
  });
});
