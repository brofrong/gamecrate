// Отдельно от атомов: тесты страниц подменяют RPC-атомы целиком через `mock.module`, и сам
// комбинатор там не проверить.
import { Cause, Effect, Exit, Queue, Result, Stream } from "effect";

export const DEFAULT_RETRY_DELAY_MS = 3_000;

/**
 * `isFatal` смотрит только типизированную ошибку. Причина без `Fail` — `Interrupt` (RPC-клиент
 * получает его, когда сервер шлёт `Exit` при деплое) или `Die` — повторяется: иначе открытая
 * вкладка теряет карточку сессии после каждого деплоя.
 *
 * Цикл в фоновом фибере, а не рекурсия `catchCauseIf`/`unwrap`: рекурсия копила слой на каждую
 * попытку (~2 КБ; при сбое API за 6 ч — около 15 МБ). Прерывание потребителя закрывает scope
 * `Stream.unwrap` — он останавливает фибер и освобождает `Queue` на любом шаге цикла.
 */
export function retryStreamUnless<
  A,
  E extends { readonly _tag: string },
  R,
>(
  make: () => Stream.Stream<A, E, R>,
  isFatal: (error: E) => boolean,
  delayMs: number = DEFAULT_RETRY_DELAY_MS,
): Stream.Stream<A, E, R> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Effect.acquireRelease(
        Queue.unbounded<A, E | Cause.Done<void>>(),
        Queue.shutdown,
      );
      yield* Effect.gen(function* () {
        while (true) {
          const exit = yield* make().pipe(
            Stream.runForEach((value) => Queue.offer(queue, value)),
            Effect.exit,
          );
          if (Exit.isSuccess(exit)) {
            // В проде `watchActive` бесконечен; конечные потоки гоняют тесты.

            yield* Queue.end(queue);
            return;
          }
          const found = Cause.findError(exit.cause);
          if (Result.isSuccess(found) && isFatal(found.success)) {
            yield* Queue.failCause(queue, exit.cause);
            return;
          }
          yield* Effect.sleep(delayMs);
        }
      }).pipe(Effect.forkScoped);
      return Stream.fromQueue(queue);
    }),
  );
}
