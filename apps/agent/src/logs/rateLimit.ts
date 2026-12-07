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
 * Окна простаивают дольше этого — подчищаем (см. `pruneIdle`): ключ хвоста,
 * который больше не пишет (контейнер закончился, а `flushDropped` по нему
 * никто не позвал), не должен держать запись в `windows` вечно.
 */
const PRUNE_IDLE_SECONDS = 5;

/**
 * Окно 1 секунда (целая, по `Math.floor(nowMs / 1000)`) на `key`: не больше
 * `perSecond` разрешений `allow` с одинаковым окном. `takeDropped` отдаёт и
 * сбрасывает число отказов `allow` по `key` с прошлого вызова —
 * `LogSink` использует его, чтобы вставить маркер `droppedMessage`.
 *
 * `windows`/`dropped` растут по числу уникальных `key` — без очистки это
 * неограниченная память (ревью Task 5, round 1, finding #2). `forget` даёт
 * явную очистку (её вызывает `LogSink.flushDropped`, когда хвост закончился),
 * а `pruneIdle` — дешёвый защитный механизм на случай ключа, для которого
 * `forget` никто не позвал: простаивающее окно без несобранных отказов можно
 * выбросить без потери данных.
 */
export class RateLimiter {
  private readonly windows = new Map<
    string,
    { windowStart: number; count: number }
  >();
  private readonly dropped = new Map<string, number>();
  /** Окно (секунда), в которое последний раз запускали `pruneIdle` — чтобы не сканировать карту на каждый вызов. */
  private lastPruneWindow: number | undefined;

  constructor(private readonly perSecond: number) {}

  allow(key: string, nowMs: number): boolean {
    this.pruneIdle(nowMs);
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

  /** Явно забыть ключ целиком (окно и несобранные отказы) — зовёт `LogSink.flushDropped`, когда хвост закончился. */
  forget(key: string): void {
    this.windows.delete(key);
    this.dropped.delete(key);
  }

  /** Сколько ключей сейчас держит окно — для тестов (проверка, что ничего не накапливается). */
  get size(): number {
    return this.windows.size;
  }

  /**
   * Не чаще раза в секунду (по текущему `nowMs`) выбрасывает окна, которые
   * простаивают дольше `PRUNE_IDLE_SECONDS` и не имеют несобранных отказов —
   * у такого ключа ничего не потеряется (отказов нет, а "окно" само по себе
   * не несёт данных, только счётчик текущей секунды).
   */
  private pruneIdle(nowMs: number): void {
    const nowWindow = Math.floor(nowMs / 1000);
    if (nowWindow === this.lastPruneWindow) return;
    this.lastPruneWindow = nowWindow;
    const idleBefore = nowWindow - PRUNE_IDLE_SECONDS;
    for (const [key, state] of this.windows) {
      if (
        state.windowStart < idleBefore &&
        (this.dropped.get(key) ?? 0) === 0
      ) {
        this.windows.delete(key);
      }
    }
  }
}
