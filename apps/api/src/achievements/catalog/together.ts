import type { Facts } from "../Facts";
import { count, type Rule, when } from "../Rule";

const section = "together" as const;

/** На сайте тариф пока не оплатить: видна только тем, кому платный уже выдали. */
const hasPaidTariff = ({ paidTariff }: Facts) => paidTariff;

export const together = {
  "bug-jar": {
    section,
    name: "Жук в банке",
    how: "Сообщи о проблеме",
    rarity: "common",
    check: ({ bugReports }) => when(bugReports > 0),
  },
  critic: {
    section,
    name: "Критик",
    how: "Оставь отзыв после игры",
    rarity: "common",
    check: ({ surveys }) => when(surveys > 0),
  },
  guestbook: {
    section,
    name: "Книга отзывов",
    how: "Оставь 10 отзывов",
    rarity: "rare",
    check: ({ surveys }) => count(surveys, 10),
  },
  "season-ticket": {
    section,
    name: "Абонемент",
    how: "Подключи платный тариф",
    rarity: "common",
    available: hasPaidTariff,
    check: ({ paidTariff }) => when(paidTariff),
  },
  regular: {
    section,
    name: "Как обычно?",
    how: "Оставайся на платном тарифе полгода",
    rarity: "epic",
    available: hasPaidTariff,
    check: ({ paidDays }) => count(paidDays, 182),
  },
} satisfies Record<string, Rule>;
