import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";

/** Месяц в формате `YYYY-MM` (например, `2026-10`). */
export const TimeMonth = Schema.String.check(
  Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])$/),
);
export type TimeMonth = typeof TimeMonth.Type;

/** `utcOffsetMinutes` — часовой пояс игрока, по нему режутся месяцы; нет — Москва. */
export const TimePeriod = Schema.Struct({
  month: TimeMonth,
  utcOffsetMinutes: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: -720, maximum: 840 })),
  ),
});
export type TimePeriod = typeof TimePeriod.Type;

/**
 * `byGame` — по убыванию минут, `sessions` — по убыванию `startedAt`. Начало и конец сессии —
 * границы её игровых отрезков в этом месяце, без очереди и загрузки. `playable: false` — игры
 * больше нет в библиотеке. `previousMinutes` — прошлый месяц: целиком, а для текущего месяца —
 * только до этого же дня и часа.
 */
export const TimeSummary = Schema.Struct({
  month: TimeMonth,
  totalMinutes: Schema.Int,
  previousMinutes: Schema.Int,
  sessionCount: Schema.Int,
  byGame: Schema.Array(
    Schema.Struct({
      appId: Schema.Int,
      name: Schema.String,
      minutes: Schema.Int,
      coverUrl: Schema.String,
      playable: Schema.Boolean,
    }),
  ),
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      appId: Schema.Int,
      name: Schema.String,
      startedAt: Schema.String,
      endedAt: Schema.String,
      minutes: Schema.Int,
    }),
  ),
});
export type TimeSummary = typeof TimeSummary.Type;

/**
 * Достижения Steam, открытые за месяц в играх, которые в этом месяце запускали у нас; новые —
 * первыми. `Private` — Steam скрывает достижения игрока, `Unlinked` — Steam не привязан.
 */
export const MonthAchievements = Schema.Union([
  Schema.TaggedStruct("Unlinked", {}),
  Schema.TaggedStruct("Private", {}),
  Schema.TaggedStruct("Ready", {
    unlocked: Schema.Array(
      Schema.Struct({
        appId: Schema.Int,
        gameName: Schema.String,
        apiName: Schema.String,
        name: Schema.String,
        description: Schema.String,
        icon: Schema.String,
        unlockedAt: Schema.String,
      }),
    ),
  }),
]);
export type MonthAchievements = typeof MonthAchievements.Type;

/** `time.achievements` ходит в Steam и отвечает секундами — поэтому отдельно от сводки. */
export const TimeRpcs = RpcGroup.make(
  Rpc.make("time.summary", { payload: TimePeriod, success: TimeSummary }),
  Rpc.make("time.achievements", {
    payload: TimePeriod,
    success: MonthAchievements,
  }),
).middleware(AuthMiddleware);
