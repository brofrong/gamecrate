// Лимитёры адреса в `missLimiter.ts`, оба — один и тот же обобщённый счётчик
// «не больше N попаданий на ключ за окно» (`makeFixedWindowLimiter`, не
// экспортируется — проверяется через оба лимитёра, которые из него собраны):
// промахи по коду ссылки (`makeShareMissLimiter`) и новые гости по ссылке
// (`makeShareJoinLimiter`, задача F1 финальной волны). Окно на адрес, сброс по
// истечении окна, адреса не влияют друг на друга, адрес клиента из X-Real-IP.
import { describe, expect, it } from "bun:test";
import {
  clientIp,
  makeShareJoinLimiter,
  makeShareMissLimiter,
  SHARE_JOIN_LIMIT,
  SHARE_JOIN_WINDOW_MS,
  SHARE_MISS_LIMIT,
  SHARE_MISS_WINDOW_MS,
} from "../../src/share/missLimiter";

describe("makeShareMissLimiter", () => {
  it(`блокирует адрес после ${SHARE_MISS_LIMIT} промахов до конца окна, потом отпускает`, () => {
    let t = 1_000;
    const limiter = makeShareMissLimiter(() => t);
    for (let i = 0; i < SHARE_MISS_LIMIT - 1; i++) limiter.miss("a");
    expect(limiter.blocked("a")).toBe(false);
    limiter.miss("a");
    expect(limiter.blocked("a")).toBe(true);
    expect(limiter.blocked("b")).toBe(false);

    t += SHARE_MISS_WINDOW_MS - 1;
    expect(limiter.blocked("a")).toBe(true);
    t += 1;
    expect(limiter.blocked("a")).toBe(false);
  });
});

describe("makeShareJoinLimiter", () => {
  it(`блокирует адрес после ${SHARE_JOIN_LIMIT} новых гостей до конца окна, потом отпускает; адреса не влияют друг на друга`, () => {
    let t = 1_000;
    const limiter = makeShareJoinLimiter(() => t);
    for (let i = 0; i < SHARE_JOIN_LIMIT - 1; i++) limiter.join("a");
    expect(limiter.blocked("a")).toBe(false);
    limiter.join("a");
    expect(limiter.blocked("a")).toBe(true);
    expect(limiter.blocked("b")).toBe(false);

    t += SHARE_JOIN_WINDOW_MS - 1;
    expect(limiter.blocked("a")).toBe(true);
    t += 1;
    expect(limiter.blocked("a")).toBe(false);
  });
});

describe("clientIp", () => {
  it("X-Real-IP, без него — общий ключ", () => {
    expect(clientIp({ "x-real-ip": " 198.51.100.4 " })).toBe("198.51.100.4");
    expect(clientIp({})).toBe("unknown");
  });
});
