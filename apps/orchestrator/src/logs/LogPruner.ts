// Ежедневная чистка таблицы логов (спека 2026-12-07 «Логи в админке», задача
// 4): по сроку хранения (`pruneLogs`), затем, если всё ещё велика, по
// суммарному объёму (`pruneLogsBySize`). Модель — `SteamLoginRunner`: раз в
// `LOG_PRUNE_INTERVAL` фоновый fiber в скоупе слоя; сбой не роняет цикл.
import {
  LOG_SIZE_LIMIT_BYTES,
  pruneLogs,
  pruneLogsBySize,
  type Db,
} from "@cg/db";
import { Duration, Effect, Layer, Schedule } from "effect";
import { logFailure } from "../SessionRunner";

/** Раз в сколько чистится таблица логов. */
export const LOG_PRUNE_INTERVAL = Duration.hours(24);

/** Одна чистка: по возрасту, затем по объёму; итог — в лог. */
const pruneOnce = Effect.gen(function* () {
  const byAge = yield* pruneLogs(new Date());
  const bySize = yield* pruneLogsBySize(LOG_SIZE_LIMIT_BYTES);
  yield* Effect.logInfo("Logs pruned", { byAge, bySize });
}).pipe(logFailure("Pruning logs failed"));

/**
 * `Effect.repeat` выполняет эффект сразу один раз, затем повторяет по
 * расписанию (планировка эффекта началась — её эффект выполнен хотя бы
 * однажды до первого шага расписания) — так что `forkScoped` сразу даёт
 * «при старте и каждые `LOG_PRUNE_INTERVAL`» без отдельного первого вызова.
 */
const make = pruneOnce.pipe(
  Effect.repeat(Schedule.spaced(LOG_PRUNE_INTERVAL)),
  Effect.forkScoped,
);

/** Слой очистки: подключается в `main.ts` поверх `Db.layer`. */
export const layer: Layer.Layer<never, never, Db> = Layer.effectDiscard(make);
