import { Atom } from "effect/reactivity";
import { Api, sessionKeys } from "@/shared/rpc";

/** Сводка времени за месяц (`"YYYY-MM"`) для страницы «Время». */
export const timeSummaryAtom = Atom.family((month: string) =>
  Api.query("time.summary", { month }),
);

/** Ключ реактивности `session`: после запуска и остановки сессии остаток минут меняется. */
export const accountPlanAtom = Api.query("account.plan", undefined, {
  reactivityKeys: sessionKeys,
});
