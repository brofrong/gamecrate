// Отдельно от `shared/lib/formatTime.ts`: там `formatMinutes` сокращает до букв («2 ч 14 м»),
// а в плане тарифа — до слов («12 ч 30 мин»).
import type { PlayerPlan, PublicTariff } from "@cg/rpc";
import type { Monetization } from "@/brands";

/** «12 ч 30 мин», «40 ч», «45 мин», «0 мин». */
export function formatMinutes(minutes: number): string {
  const total = Math.max(0, Math.floor(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours === 0) return `${rest} мин`;
  return rest === 0 ? `${hours} ч` : `${hours} ч ${rest} мин`;
}

const planDateFormatter = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  day: "numeric",
  month: "long",
});

/** По Москве, независимо от часового пояса браузера. */
export function formatPlanDate(iso: string): string {
  return planDateFormatter.format(new Date(iso));
}

/**
 * Минимум каталога проверяется первым: при равных приоритетах (например, один «Базовый»)
 * очередь у всех общая. Архивного `tariff` в каталоге может не быть — тогда его собственный
 * приоритет служит границей.
 */
export function tariffPriorityLabel(
  tariff: PublicTariff,
  tariffs: ReadonlyArray<PublicTariff>,
): string {
  const priorities = tariffs.map((t) => t.queuePriority);
  const max = Math.max(tariff.queuePriority, ...priorities);
  const min = Math.min(tariff.queuePriority, ...priorities);
  if (tariff.queuePriority === min) return "Общая очередь";
  if (tariff.queuePriority === max) return "Без очереди";
  return "Приоритет в очереди";
}

export function hasHigherTariff(plan: PlayerPlan): boolean {
  return plan.tariffs.some((t) => t.queuePriority > plan.tariff.queuePriority);
}

/** Только у витрины со своими тарифами: у партнёра ссылка вела бы на страницу подписки. */

export function showHigherTariffHint(
  monetization: Monetization,
  plan: PlayerPlan,
): boolean {
  return monetization.kind === "own" && hasHigherTariff(plan);
}
