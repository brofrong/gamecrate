// Ограничитель скорости строк лога по ключу (спека 2026-12-07 «Логи в
// админке» §«Доставка с агента»): хвост файла/контейнера сессии или
// установки может сгенерировать неограниченный поток (зависший процесс,
// спам в stdout) — отсекаем лишнее здесь, до общего буфера логов. Своя
// строка агента (`LogSink.push`) через этот класс не идёт — у неё нет потолка.

/** Потолок хвостов на один источник (`key`), строк/с. */
export const TAIL_RATE_PER_SOURCE = 200;
/** Общий потолок хвостов на сервер (все ключи вместе), строк/с. */
export const TAIL_RATE_PER_SERVER = 500;

/**
 * Окно 1 секунда (целая, по `Math.floor(nowMs / 1000)`) на `key`: не больше
 * `perSecond` разрешений `allow` с одинаковым окном. `takeDropped` отдаёт и
 * сбрасывает число отказов `allow` по `key` с прошлого вызова —
 * `LogSink` использует его, чтобы вставить маркер `droppedMessage`.
 */
export class RateLimiter {
  private readonly windows = new Map<
    string,
    { windowStart: number; count: number }
  >();
  private readonly dropped = new Map<string, number>();

  constructor(private readonly perSecond: number) {}

  allow(key: string, nowMs: number): boolean {
    const windowStart = Math.floor(nowMs / 1000);
    const state = this.windows.get(key);
    if (state === undefined || state.windowStart !== windowStart) {
      this.windows.set(key, { windowStart, count: 1 });
      return true;
    }
    if (state.count >= this.perSecond) {
      this.dropped.set(key, (this.dropped.get(key) ?? 0) + 1);
      return false;
    }
    state.count++;
    return true;
  }

  takeDropped(key: string): number {
    const n = this.dropped.get(key) ?? 0;
    this.dropped.delete(key);
    return n;
  }
}
