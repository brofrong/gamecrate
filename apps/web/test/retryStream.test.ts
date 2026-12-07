// Юнит-тест `retryStreamUnless` (`src/lib/retryStream.ts`) напрямую, без WebSocket-клиента
// и без заглушки `../src/rpc` — та подменяется целиком `mock.module` во всех тестах
// страниц (`myGamesPage.test.tsx`, `queueWatcher.test.tsx`), так что сам комбинатор там
// не проверить (ревью задачи 4, раунд 1, пункт 2). Короткая задержка (`DELAY_MS`) вместо
// продовых 3 с (`DEFAULT_RETRY_DELAY_MS`), чтобы тесты не ждали.
import { Cause, Effect, Exit, Stream } from "effect";
import { describe, expect, it } from "bun:test";
import {
  DEFAULT_RETRY_DELAY_MS,
  retryStreamUnless,
} from "../src/lib/retryStream";

const DELAY_MS = 5;

type Boom = { readonly _tag: "Boom" };
type Unauthorized = { readonly _tag: "Unauthorized" };

describe("retryStreamUnless", () => {
  it("по умолчанию ждёт 3 секунды (прод: activeSessionAtom)", () => {
    expect(DEFAULT_RETRY_DELAY_MS).toBe(3_000);
  });

  it("переподписывается на обычную типизированную ошибку и продолжает поток", async () => {
    let attempts = 0;
    const stream = retryStreamUnless<number, Boom, never>(
      () => {
        attempts += 1;
        return attempts === 1
          ? Stream.fail<Boom>({ _tag: "Boom" })
          : Stream.make(1, 2, 3);
      },
      () => false,
      DELAY_MS,
    );

    const result = await Effect.runPromise(Stream.runCollect(stream));

    expect(result).toEqual([1, 2, 3]);
    expect(attempts).toBe(2);
  });

  it("Unauthorized фатален — уходит как есть после одной попытки, без повтора", async () => {
    let attempts = 0;
    const stream = retryStreamUnless<number, Unauthorized, never>(
      () => {
        attempts += 1;
        return Stream.fail<Unauthorized>({ _tag: "Unauthorized" });
      },
      (error) => error._tag === "Unauthorized",
      DELAY_MS,
    );

    const exit = await Effect.runPromiseExit(Stream.runCollect(stream));

    expect(Exit.isFailure(exit)).toBe(true);
    expect(attempts).toBe(1);
  });

  it(
    "Interrupt-причина без типизированной ошибки (сервер шлёт Exit при штатном " +
      "деплое/перезапуске, RpcClient.ts) не фатальна — переподписывается",
    async () => {
      let attempts = 0;
      const stream = retryStreamUnless<number, Unauthorized, never>(
        () => {
          attempts += 1;
          return attempts === 1 ? Stream.failCause(Cause.interrupt()) : Stream.make(42);
        },
        (error) => error._tag === "Unauthorized",
        DELAY_MS,
      );

      const result = await Effect.runPromise(Stream.runCollect(stream));

      expect(result).toEqual([42]);
      expect(attempts).toBe(2);
    },
  );

  it("defect (Die), как Interrupt, не фатален — переподписывается", async () => {
    let attempts = 0;
    const stream = retryStreamUnless<number, Unauthorized, never>(
      () => {
        attempts += 1;
        return attempts === 1 ? Stream.die("boom") : Stream.make(7);
      },
      (error) => error._tag === "Unauthorized",
      DELAY_MS,
    );

    const result = await Effect.runPromise(Stream.runCollect(stream));

    expect(result).toEqual([7]);
    expect(attempts).toBe(2);
  });
});
