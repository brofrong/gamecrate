import type {
  AchievementProgress,
  AchievementRarity,
  AchievementSection,
} from "@cg/rpc";
import type { Facts } from "./Facts";
import { MINUTE } from "./localTime";

export type Verdict = {
  readonly earned: boolean;
  readonly progress?: AchievementProgress;
};

export type Rule = {
  readonly section: AchievementSection;
  readonly name: string;
  /** Что сделать, словами для игрока. */
  readonly how: string;
  readonly rarity: AchievementRarity;
  readonly secret?: true;
  /** Показывать ли её этому игроку: может ли он получить её сейчас; нет — показываем всем. */
  readonly available?: (facts: Facts) => boolean;
  readonly check: (facts: Facts) => Verdict;
};

export const when = (earned: boolean): Verdict => ({ earned });

/** `current` — что показать в прогрессе, если это не то же, что решает выдачу. */
export const count = (
  value: number,
  target: number,
  current = value,
): Verdict => ({
  earned: value >= target,
  progress: { value: Math.min(current, target), target, unit: "count" },
});

export const hours = (
  ms: number,
  targetHours: number,
  currentMs = ms,
): Verdict => {
  const target = targetHours * 60;
  return {
    earned: ms >= target * MINUTE,
    progress: {
      value: Math.min(Math.floor(currentMs / MINUTE), target),
      target,
      unit: "minutes",
    },
  };
};
