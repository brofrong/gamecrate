import { AchievementsRpcs, CurrentUser } from "@cg/rpc";
import { DateTime, Effect, Stream } from "effect";
import { SteamCharts } from "../library/SteamCharts";
import { Achievements } from "./Achievements";
import * as PlayerFacts from "./PlayerFacts";

export const AchievementsRpcHandlers = AchievementsRpcs.toLayer(
  Effect.gen(function* () {
    const achievements = yield* Achievements;
    const charts = yield* SteamCharts;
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
      "achievements.playing": (report) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const now = yield* DateTime.nowAsDate;
          if (yield* PlayerFacts.playing(current.id, report, now))
            yield* achievements.check(current.id, now);
        }),
      "achievements.done": ({ what }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const now = yield* DateTime.nowAsDate;
          yield* PlayerFacts.done(current.id, what, now);
          return (yield* achievements.check(current.id, now)).length;
        }),
      "achievements.wanted": ({ appId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const { items } = yield* charts.current;
          yield* PlayerFacts.wanted(
            current.id,
            appId,
            items,
            yield* DateTime.nowAsDate,
          );
        }),
    });
  }),
);
