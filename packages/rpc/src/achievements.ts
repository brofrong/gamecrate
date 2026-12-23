import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";
import {
  achievementIds,
  achievementRarities,
  achievementSections,
} from "./literals";

export { achievementIds };
export type AchievementId = (typeof achievementIds)[number];

export const AchievementSection = Schema.Literals(achievementSections);
export type AchievementSection = typeof AchievementSection.Type;

export const AchievementRarity = Schema.Literals(achievementRarities);
export type AchievementRarity = typeof AchievementRarity.Type;

export const AchievementProgress = Schema.Struct({
  value: Schema.Int,
  target: Schema.Int,
  unit: Schema.Literals(["count", "minutes"]),
});
export type AchievementProgress = typeof AchievementProgress.Type;

const place = { section: AchievementSection, rarity: AchievementRarity };

/** Строка, а не список id: старая вкладка должна прочитать ответ с ачивкой, которой не знает. */
const id = Schema.String;

/** `share` — доля игроков в процентах; `null` — игравших мало, цифра ничего не значит. */
export const OpenedAchievement = Schema.TaggedStruct("Opened", {
  id,
  ...place,
  name: Schema.String,
  how: Schema.String,
  secret: Schema.Boolean,
  earnedAt: Schema.String,
  share: Schema.NullOr(Schema.Number),
});
export type OpenedAchievement = typeof OpenedAchievement.Type;

/**
 * `Hidden` — секретная ещё не получена: ни id, ни названия, чтобы не подсмотреть в сети.
 * `Sealed` — получена, но не распечатана; название отдаёт `achievements.open`.
 */
export const AchievementView = Schema.Union([
  Schema.TaggedStruct("Hidden", place),
  Schema.TaggedStruct("Locked", {
    id,
    ...place,
    name: Schema.String,
    how: Schema.String,
    progress: Schema.NullOr(AchievementProgress),
    share: Schema.NullOr(Schema.Number),
  }),
  Schema.TaggedStruct("Sealed", { id, ...place }),
  OpenedAchievement,
]);
export type AchievementView = typeof AchievementView.Type;

/** По порядку показа; недоступных этому игроку здесь нет. */
export const AchievementList = Schema.Struct({
  items: Schema.Array(AchievementView),
});
export type AchievementList = typeof AchievementList.Type;

/** Один ответ на неизвестную, закрытую и секретную: иначе перебором id нашли бы секретные. */
export class AchievementNotFound extends Schema.TaggedError<AchievementNotFound>()(
  "AchievementNotFound",
  {},
) {}

/** Часовой пояс игрока, имя IANA; непонятное сервер заменит на Москву. */
const PlayerClock = Schema.Struct({
  timeZone: Schema.String.check(Schema.isMaxLength(64)),
});

export const AchievementsRpcs = RpcGroup.make(
  Rpc.make("achievements.list", {
    payload: PlayerClock,
    success: AchievementList,
  }),
  Rpc.make("achievements.open", {
    payload: Schema.Struct({ id: Schema.String }),
    success: OpenedAchievement,
    error: AchievementNotFound,
  }),
  Rpc.make("achievements.watchUnopened", {
    payload: PlayerClock,
    success: Schema.Int,
    stream: true,
  }),
).middleware(AuthMiddleware);
