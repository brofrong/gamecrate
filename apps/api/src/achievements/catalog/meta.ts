import type { Facts } from "../Facts";
import { count, type Rule } from "../Rule";

const section = "meta" as const;

const openedAtLeast =
  (target: number) =>
  ({ opened }: Facts) =>
    count(opened.total, target);

export const meta = {
  a10: {
    section,
    name: "Первый десяток",
    how: "Открой 10 ачивок",
    rarity: "common",
    check: openedAtLeast(10),
  },
  a50: {
    section,
    name: "Весь в значках",
    how: "Открой 50 ачивок",
    rarity: "epic",
    check: openedAtLeast(50),
  },
  a100: {
    section,
    name: "Трон",
    how: "Открой 100 ачивок",
    rarity: "legendary",
    check: openedAtLeast(100),
  },
  detective: {
    section,
    name: "Сыщик",
    how: "Открой 5 секретных ачивок",
    rarity: "rare",
    check: ({ opened }) => count(opened.secret, 5),
  },
  "all-holidays": {
    section,
    name: "Круглый год праздник",
    how: "Открой 10 праздничных ачивок",
    rarity: "legendary",
    check: ({ opened }) => count(opened.holidays, 10),
  },
} satisfies Record<string, Rule>;
