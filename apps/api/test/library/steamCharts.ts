import { Effect, Layer } from "effect";
import {
  type ChartsState,
  emptyCharts,
  SteamCharts,
} from "../../src/library/SteamCharts";

/** Списки Steam без похода в сеть. */
export const steamChartsOf = (state: ChartsState) =>
  Layer.succeed(
    SteamCharts,
    SteamCharts.of({
      current: Effect.sync(() => state),
      refresh: Effect.succeed(true),
    }),
  );

export const noSteamCharts = steamChartsOf(emptyCharts);
