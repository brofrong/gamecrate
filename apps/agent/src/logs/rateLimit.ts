// Хвост файла или контейнера может дать неограниченный поток (зависший процесс,
// спам в stdout): лишнее отсекается до общего буфера логов.

/** Строк/с на один источник (`key`). */
export const TAIL_RATE_PER_SOURCE = 200;
/** Строк/с на сервер, все ключи вместе. */
export const TAIL_RATE_PER_SERVER = 500;

/** Ключ хвоста, по которому никто не позвал `flushDropped`, не должен жить в `windows` вечно. */
const PRUNE_IDLE_SECONDS = 5;

/**
 * Окно — целая секунда на `key`. Карты растут по числу уникальных ключей:
 * `forget` чистит явно, `pruneIdle` страхует ключи, для которых его не позвали.
 */
export class RateLimiter {
  private readonly windows = new Map<
    string,
    { windowStart: number; count: number }
  >();
  private readonly dropped = new Map<string, number>();
  /** Чтобы не сканировать карту на каждый вызов. */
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

  forget(key: string): void {
    this.windows.delete(key);
    this.dropped.delete(key);
  }

  /** Для тестов: ничего не накапливается. */
  get size(): number {
    return this.windows.size;
  }

  /** Окно без несобранных отказов не несёт данных: его можно выбросить без потерь. */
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
