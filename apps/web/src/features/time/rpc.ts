import { Atom } from "effect/reactivity";
import { monthUtcOffset } from "@/shared/lib/formatTime";
import { Api, sessionKeys } from "@/shared/rpc";

const period = (month: string) => ({
  month,
  utcOffsetMinutes: monthUtcOffset(month),
});

/** Сводка за месяц (`"YYYY-MM"`). Ключ `session`: после сыгранной сессии цифры меняются. */
export const timeSummaryAtom = Atom.family((month: string) =>
  Api.query("time.summary", period(month), { reactivityKeys: sessionKeys }),
);

export const monthAchievementsAtom = Atom.family((month: string) =>
  Api.query("time.achievements", period(month)),
);
