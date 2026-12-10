// Атомы RPC тарифа: остаток минут, каталог тарифов и сводка наигранного времени.
import { Atom } from "effect/reactivity";
import { Api, sessionKeys } from "@/shared/rpc";

/** Сводка времени за месяц (`"YYYY-MM"`) для страницы «Время». */
export const timeSummaryAtom = Atom.family((month: string) =>
  Api.query("time.summary", { month }),
);

/**
 * Тариф, остаток минут и каталог тарифов/пакетов часов текущего игрока (карточка
 * `/app`, страница тарифов `/app/plans`, спека §2/§7). Ключ реактивности `session` —
 * после `session.start` (и остановки) остаток минут мог измениться.
 */
export const accountPlanAtom = Api.query("account.plan", undefined, {
  reactivityKeys: sessionKeys,
});
