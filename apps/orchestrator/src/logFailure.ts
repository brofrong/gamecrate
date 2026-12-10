import { Cause, Effect } from "effect";

/** Сбой обработчика не должен ронять фоновый цикл: логируем (кроме прерывания). */
export const logFailure =
  (message: string, annotations: Record<string, unknown> = {}) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<void, never, R> =>
    effect.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError(message, Cause.pretty(cause)),
      ),
      Effect.annotateLogs(annotations),
    );
