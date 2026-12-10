import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";

/** Месяц в формате `YYYY-MM` (например, `2026-10`). */
export const TimeMonth = Schema.String.check(
  Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])$/),
);
export type TimeMonth = typeof TimeMonth.Type;

/** `byGame` — по убыванию минут, `sessions` — по убыванию `startedAt`. */
export const TimeSummary = Schema.Struct({
  month: TimeMonth,
  totalMinutes: Schema.Int,
  sessionCount: Schema.Int,
  byGame: Schema.Array(
    Schema.Struct({
      appId: Schema.Int,
      name: Schema.String,
      minutes: Schema.Int,
    }),
  ),
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      appId: Schema.Int,
      name: Schema.String,
      startedAt: Schema.String,
      minutes: Schema.Int,
    }),
  ),
});
export type TimeSummary = typeof TimeSummary.Type;

export const TimeRpcs = RpcGroup.make(
  Rpc.make("time.summary", {
    payload: Schema.Struct({ month: TimeMonth }),
    success: TimeSummary,
  }),
).middleware(AuthMiddleware);
