import type { AchievementList, AchievementView } from "@cg/rpc";

export const opened = (
  id: string,
  over: Partial<Extract<AchievementView, { _tag: "Opened" }>> = {},
) =>
  ({
    _tag: "Opened",
    id,
    section: "first",
    rarity: "common",
    name: "Первый запуск",
    how: "Запусти первую игру в облаке",
    secret: false,
    earnedAt: new Date().toISOString(),
    share: 41,
    ...over,
  }) as const;

export const locked = (
  id: string,
  over: Partial<Extract<AchievementView, { _tag: "Locked" }>> = {},
) =>
  ({
    _tag: "Locked",
    id,
    section: "hours",
    rarity: "rare",
    name: "Полтинник",
    how: "Наиграй 50 часов",
    progress: null,
    share: null,
    ...over,
  }) as const;

export const sealed = (id: string) =>
  ({ _tag: "Sealed", id, section: "tech", rarity: "epic" }) as const;

export const hidden = {
  _tag: "Hidden",
  section: "secrets",
  rarity: "rare",
} as const;

export const list = (
  ...items: ReadonlyArray<AchievementView>
): AchievementList => ({ items });
