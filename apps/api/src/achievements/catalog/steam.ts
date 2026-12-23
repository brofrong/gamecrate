import type { Facts } from "../Facts";
import { HOUR, msOfDay } from "../localTime";
import { count, type Rule, when } from "../Rule";

const section = "steam" as const;
const available = ({ steamLinked }: Facts) => steamLinked;

const EVENING = 6 * HOUR;
const COMBO = 5;

export const steam = {
  "got-one": {
    section,
    name: "Есть одна!",
    how: "Открой достижение Steam, играя у нас",
    rarity: "common",
    available,
    check: ({ unlocks }) => count(unlocks.length, 1),
  },
  magpie: {
    section,
    name: "Сорока",
    how: "Открой 50 достижений Steam, играя у нас",
    rarity: "rare",
    available,
    check: ({ unlocks }) => count(unlocks.length, 50),
  },
  chest: {
    section,
    name: "Сундук звенит",
    how: "Открой 250 достижений Steam, играя у нас",
    rarity: "epic",
    available,
    check: ({ unlocks }) => count(unlocks.length, 250),
  },
  combo: {
    section,
    name: "Комбо",
    how: "Открой 5 достижений за вечер",
    rarity: "rare",
    available,
    check: ({ unlocks }) => {
      const sorted = unlocks.toSorted((a, b) => a - b);
      return when(
        sorted.some(
          (at, index) =>
            (sorted[index + COMBO - 1] ?? Number.POSITIVE_INFINITY) - at <=
            EVENING,
        ),
      );
    },
  },
  almost: {
    section,
    name: "Чуть-чуть не хватает",
    how: "Открой 90% достижений в одной игре",
    rarity: "rare",
    available,
    check: ({ steamAlmost }) => when(steamAlmost),
  },
  platinum: {
    section,
    name: "Без остатка",
    how: "Открой все достижения в одной игре",
    rarity: "legendary",
    available,
    check: ({ steamComplete }) => when(steamComplete),
  },
  bat: {
    section,
    name: "Ночная добыча",
    how: "Открой достижение между 2 и 5 часами ночи",
    rarity: "rare",
    available,
    check: ({ unlocks }) =>
      when(
        unlocks.some((at) => msOfDay(at) >= 2 * HOUR && msOfDay(at) < 5 * HOUR),
      ),
  },
  "rare-gem": {
    section,
    name: "Один из ста",
    how: "Открой достижение, которое есть меньше чем у 1% игроков",
    rarity: "epic",
    available,
    check: ({ rareUnlock }) => when(rareUnlock),
  },
} satisfies Record<string, Rule>;
