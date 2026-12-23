import type {
  AchievementProgress,
  AchievementRarity,
  AchievementSection,
} from "@cg/rpc";

/** Порядок разделов на странице. */
export const SECTIONS: ReadonlyArray<
  readonly [id: AchievementSection, title: string]
> = [
  ["first", "Первые шаги"],
  ["hours", "Часы в игре"],
  ["clock", "Время суток и дни"],
  ["holidays", "Праздники"],
  ["games", "Игры и жанры"],
  ["steam", "Достижения внутри игр"],
  ["friends", "С друзьями"],
  ["tech", "Связь и техника"],
  ["together", "Вместе с нами"],
  ["secrets", "Секреты"],
  ["meta", "Ачивки за ачивки"],
];

export const RARITIES: Readonly<Record<AchievementRarity, string>> = {
  common: "Обычная",
  rare: "Редкая",
  epic: "Эпическая",
  legendary: "Легендарная",
};

/** «3 из 10», «43 из 50 ч», до первого часа — «38 мин из 10 ч». */
export const progressText = ({
  value,
  target,
  unit,
}: AchievementProgress): string => {
  const number = (n: number) => n.toLocaleString("ru-RU");
  if (unit === "count") return `${number(value)} из ${number(target)}`;
  const hours = number(target / 60);
  return value > 0 && value < 60
    ? `${value} мин из ${hours} ч`
    : `${number(Math.floor(value / 60))} из ${hours} ч`;
};

export const shareText = (share: number): string =>
  share === 0
    ? "Пока ни у кого нет"
    : `Есть у ${share.toLocaleString("ru-RU")} % игроков`;
