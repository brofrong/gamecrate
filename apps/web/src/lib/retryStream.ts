// Переподписка на падающий Effect-поток (`activeSessionAtom`'s `session.watchActive`,
// `rpc.ts`) — своя логика, отдельно от `rpc.ts`, чтобы её можно было юнит-тестировать
// без WebSocket-клиента и без заглушки `../src/rpc` (та подменяется целиком через
// `mock.module` во всех тестах страниц, так что сам комбинатор там не проверить).
import { Cause, Effect, Result, Stream } from "effect";

/** Пауза перед переподпиской по умолчанию (прод: `activeSessionAtom`). */
export const DEFAULT_RETRY_DELAY_MS = 3_000;

/**
 * Повторяет поток `make()`, пока его причина сбоя не фатальна по `isFatal`
 * (пауза `delayMs`, по умолчанию 3 с); иначе уходит как есть, без повтора.
 * Каждая попытка — свежий `make()` (новая подписка).
 *
 * `isFatal` проверяется только по типизированной ошибке `E` (`Cause.findError`
 * ищет первую `Fail`-причину во всей причине сбоя — `Stream.catchCauseIf` ловит
 * целую `Cause`, не только `Fail`). Любая причина без типизированной `Fail`-ошибки
 * (например, `Interrupt` — RPC-клиент получает его как значение через свою очередь,
 * когда сервер посылает `Exit` при штатном перезапуске/деплое, `RpcClient.ts`, —
 * или defect/`Die`) — не фатальна и повторяется так же, как обычная ошибка: без
 * этого открытая вкладка теряла бы карточку сессии до перезагрузки после каждого
 * деплоя сервера.
 *
 * Настоящее прерывание *потребителя* этого потока (атом отписался/переподписался,
 * тест прервал фибер) сюда не попадает: Effect не прогоняет собственное прерывание
 * фибера через обработчики ошибок (`catchCauseIf`/`catchCause` — это обработчики
 * сбоев, не финализаторы), они видят только то, что пришло как значение через
 * обычный канал ошибок потока (как тот самый `Interrupt` от сервера выше). Отмена
 * подписки продолжает работать как обычно, независимо от этой функции.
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
  return make().pipe(
    Stream.catchCauseIf(
      (cause) => {
        const found = Cause.findError(cause);
        return !(Result.isSuccess(found) && isFatal(found.success));
      },
      () =>
        Stream.unwrap(
          Effect.sleep(delayMs).pipe(
            Effect.as(retryStreamUnless(make, isFatal, delayMs)),
          ),
        ),
    ),
  );
}
