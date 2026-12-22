// Ежедневная чистка таблицы логов: по сроку хранения, затем, если всё ещё велика, по
// суммарному объёму; заодно — старые замеры стрима. Сбой не роняет цикл.
import {
  LOG_SIZE_LIMIT_BYTES,
  pruneLogs,
  pruneLogsBySize,
  pruneStreamHealth,
  type Db,
} from "@cg/db";
import { Duration, Effect, Layer, Schedule } from "effect";
import { logFailure } from "../logFailure";

export const LOG_PRUNE_INTERVAL = Duration.hours(24);

const pruneOnce = Effect.gen(function* () {
  const byAge = yield* pruneLogs(new Date());
  const bySize = yield* pruneLogsBySize(LOG_SIZE_LIMIT_BYTES);
  const streamHealth = yield* pruneStreamHealth(new Date());
  yield* Effect.logInfo("Logs pruned", { byAge, bySize, streamHealth });
}).pipe(logFailure("Pruning logs failed"));

/** `Effect.repeat` выполняет эффект сразу, затем по расписанию: чистка при старте и далее. */
const make = pruneOnce.pipe(
  Effect.repeat(Schedule.spaced(LOG_PRUNE_INTERVAL)),
  Effect.forkScoped,
);

export const layer: Layer.Layer<never, never, Db> = Layer.effectDiscard(make);
