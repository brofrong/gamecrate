import { expect, it } from "bun:test";
import { earlierTodaySeconds } from "../../../src/features/session/playedToday";

it("сегодня: та же игра, прошлые сессии, только сегодняшние", () => {
  const now = new Date(2026, 11, 23, 20, 0);
  const session = (
    sessionId: string,
    appId: number,
    startedAt: Date,
    minutes: number,
  ) => ({
    sessionId,
    appId,
    name: "Игра",
    startedAt: startedAt.toISOString(),
    endedAt: startedAt.toISOString(),
    minutes,
  });
  const today = new Date(2026, 11, 23, 0, 5);
  expect(
    earlierTodaySeconds(
      [
        session("now", 620, today, 84),
        session("morning", 620, today, 46),
        session("noon", 620, today, 4),
        session("other", 400, today, 30),
        session("yesterday", 620, new Date(2026, 11, 22, 23, 55), 60),
      ],
      { appId: 620, sessionId: "now" },
      now,
    ),
  ).toBe(50 * 60);
});
