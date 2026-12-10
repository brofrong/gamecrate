// Переподписка на падающий Effect-поток (`activeSessionAtom`'s `session.watchActive`,
// `features/session/rpc.ts`) — своя логика, отдельно от атомов, чтобы её можно было
// юнит-тестировать без WebSocket-клиента и без заглушек RPC-атомов (те подменяются целиком
// через `mock.module` во всех тестах страниц, так что сам комбинатор там не проверить).
import { Cause, Effect, Exit, Queue, Result, Stream } from "effect";

/** Пауза перед переподпиской по умолчанию (прод: `activeSessionAtom`). */
export const DEFAULT_RETRY_DELAY_MS = 3_000;

/**
 * Повторяет поток `make()`, пока его причина сбоя не фатальна по `isFatal`
 * (пауза `delayMs`, по умолчанию 3 с); иначе уходит как есть, без повтора.
 * Каждая попытка — свежий `make()` (новая подписка).
 *
 * `isFatal` проверяется только по типизированной ошибке `E` (`Cause.findError`
 * ищет первую `Fail`-причину во всей причине сбоя). Любая причина без
 * типизированной `Fail`-ошибки (например, `Interrupt` — RPC-клиент получает его
 * как значение через свою очередь, когда сервер посылает `Exit` при штатном
 * перезапуске/деплое, `RpcClient.ts`, — или defect/`Die`) — не фатальна и
 * повторяется так же, как обычная ошибка: без этого открытая вкладка теряла бы
 * карточку сессии до перезагрузки после каждого деплоя сервера.
 *
 * Реализация плоская — один `while`-цикл в фоновом фибере, пишущий значения в
 * `Queue`, а не рекурсия, строящая новый слой `catchCauseIf`/`unwrap` на каждую
 * попытку (ревью финала ветки, minor 1): та версия не освобождала вложенные
 * слои до перезагрузки вкладки, и при сбое API на много часов накапливала их
 * по одному на попытку (~2 КБ/слой — при переподключении раз в 3 с за 6 ч это
 * около 15 МБ). Здесь на попытку — только локальные переменные цикла, без
 * накопления: `Effect.exit` оборачивает ровно одну попытку `make()`, и либо
 * она фатальна (пишем `Queue.failCause` и выходим), либо нет (ждём `delayMs`
 * и пробуем заново тем же циклом).
 *
 * Прерывание *потребителя* этого потока (атом отписался/переподписался, тест
 * прервал фибер) закрывает scope `Stream.unwrap`, что останавливает фоновый
 * фибер (`Effect.forkScoped`) и освобождает `Queue` (`Effect.acquireRelease`),
 * независимо от того, на каком шаге цикла он был — на самой попытке или на
 * паузе `Effect.sleep`.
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
            // `make()` завершился сам (не наш случай в проде — `watchActive`
            // бесконечен, но `retryStreamUnless` общего назначения, и тесты
            // гоняют конечные потоки), повторять нечего.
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
