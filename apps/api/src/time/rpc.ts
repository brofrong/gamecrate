import { CurrentUser, TimeRpcs } from "@cg/rpc";
import { DateTime, Effect } from "effect";
import { monthAchievements } from "./MonthAchievements";
import { monthSummary } from "./TimeRepo";

export const TimeRpcHandlers = TimeRpcs.toLayer({
  "time.summary": (period) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      return yield* monthSummary(current.id, period, yield* DateTime.nowAsDate);
    }),
  "time.achievements": (period) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      return yield* monthAchievements(
        current.id,
        current.steamId,
        period,
        yield* DateTime.nowAsDate,
      );
    }),
});
