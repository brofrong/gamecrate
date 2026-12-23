import { Effect, Layer, Stream } from "effect";
import { Achievements } from "../../src/achievements/Achievements";

/** Для тестов приложения, которым раздел не нужен. */
export const noAchievements = Layer.succeed(Achievements, {
  start: new Date(0),
  check: () => Effect.succeed([]),
  list: () => Effect.succeed({ items: [] }),
  open: () => Effect.die("не нужен тесту"),
  watchUnopened: () => Stream.empty,
});
