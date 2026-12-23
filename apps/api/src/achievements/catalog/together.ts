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
  patron: {
    section,
    name: "Меценат",
    how: "Купи игру из раздела «В тренде»",
    rarity: "rare",
    available: ({ steamLinked }) => steamLinked,
    check: ({ bought }) => when(bought),
  },
  entomologist: {
    section,
    name: "Энтомолог",
    how: "Найди 5 ошибок, которые мы подтвердили",
    rarity: "legendary",
    check: ({ confirmedBugs }) => count(confirmedBugs, 5),
  },
} satisfies Record<string, Rule>;
