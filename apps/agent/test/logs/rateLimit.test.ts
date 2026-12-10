// RateLimiter (Task 5, раунд правок 1): забывание ключа (`forget`) и
// подчистка простаивающих окон — без них `windows`/`dropped` росли бы
// бесконечно по количеству уникальных ключей хвостов (ревью finding #2).
import { describe, expect, it } from "bun:test";
import { RateLimiter } from "../../src/logs/rateLimit";

describe("RateLimiter", () => {
  it("forget removes both the window and the dropped count for a key", () => {
    const limiter = new RateLimiter(2);
    limiter.allow("k", 0);
    limiter.allow("k", 0);
    // Третий вызов в том же окне — выброшен, есть что забывать.
    expect(limiter.allow("k", 0)).toBe(false);
    expect(limiter.size).toBe(1);

    limiter.forget("k");

    expect(limiter.size).toBe(0);
    expect(limiter.takeDropped("k")).toBe(0);
    // Свежий ключ в то же окно — не помнит прежний счёт (иначе первый allow
    // после forget сразу получил бы отказ).
    expect(limiter.allow("k", 0)).toBe(true);
    expect(limiter.allow("k", 0)).toBe(true);
  });

  it("forget on an unknown key is a no-op", () => {
    const limiter = new RateLimiter(10);
    expect(() => limiter.forget("never-seen")).not.toThrow();
  });

  it("idle windows with no pending drops are pruned opportunistically, so many unique keys don't accumulate", () => {
    const limiter = new RateLimiter(200);
    for (let i = 0; i < 1000; i++) {
      // Каждый ключ — новое окно (сдвиг на 10 с) и используется только раз:
      // предел 200/с не задевается, отказов (и значит `dropped`) нет.
      limiter.allow(`k${i}`, i * 10_000);
    }
    // Без подчистки здесь осталась бы 1000 записей.
    expect(limiter.size).toBeLessThan(10);
  });

  it("a key with a pending (uncollected) drop is not pruned away", () => {
    const limiter = new RateLimiter(1);
    limiter.allow("busy", 0);
    // Отказ — есть несобранный dropped у этого ключа.
    expect(limiter.allow("busy", 0)).toBe(false);
    // Много других ключей далеко в будущем — триггерит подчистку простоя.
    for (let i = 0; i < 20; i++)
      limiter.allow(`other${i}`, 100_000 + i * 10_000);
    // `busy` всё ещё должен быть на счету: takeDropped должен вернуть 1, не 0.
    expect(limiter.takeDropped("busy")).toBe(1);
  });
});
