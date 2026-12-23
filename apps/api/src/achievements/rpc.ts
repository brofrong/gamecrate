import { AchievementsRpcs, CurrentUser } from "@cg/rpc";
import { DateTime, Effect, Stream } from "effect";
import { Achievements } from "./Achievements";

export const AchievementsRpcHandlers = AchievementsRpcs.toLayer(
  Effect.gen(function* () {
    const achievements = yield* Achievements;
    return AchievementsRpcs.of({
      "achievements.list": ({ timeZone }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          return yield* achievements.list(
            current.id,
            timeZone,
            yield* DateTime.nowAsDate,
          );
        }),
      "achievements.open": ({ id }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          return yield* achievements.open(
            current.id,
            id,
            yield* DateTime.nowAsDate,
          );
        }),
      "achievements.watchUnopened": ({ timeZone }) =>
        Stream.unwrap(
          CurrentUser.useSync((current) =>
            achievements.watchUnopened(current.id, timeZone),
          ),
        ),
    });
  }),
);
