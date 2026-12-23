import type { TimeSummary } from "@cg/rpc";

const localDay = (date: Date) => date.toDateString();

/** Сколько секунд сегодня играли в эту игру в прошлых сессиях; день — по часам браузера. */
export const earlierTodaySeconds = (
  sessions: TimeSummary["sessions"],
  current: { readonly appId: number; readonly sessionId: string },
  now: Date,
): number =>
  sessions
    .filter(
      (session) =>
        session.appId === current.appId &&
        session.sessionId !== current.sessionId &&
        localDay(new Date(session.startedAt)) === localDay(now),
    )
    .reduce((sum, { minutes }) => sum + minutes * 60, 0);
