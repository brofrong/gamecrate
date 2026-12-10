// Лимиты по адресу:
// - промахи по коду ссылки: код короткий (6 символов), поэтому подбор сдерживается здесь;
//   исчерпавший лимит до конца окна получает «ссылка не действует» даже на верный код —
//   подбирающий не отличит попадание от промаха;
// - новые гости: число гостей по ссылке не ограничено, но `/join` можно дёргать скриптом
//   (`Origin` подделывается), а каждый вход — строка гостя, токен Selkies и пересборка
//   доступа агентом. Повторный вход по живой cookie не считается. Люди за одним NAT редко
//   заходят чаще лимита.
// Счётчики в памяти процесса: после рестарта начинаются заново, этого достаточно.

export const SHARE_MISS_LIMIT = 30;

/** Мс. */
export const SHARE_MISS_WINDOW_MS = 10 * 60_000;

export const SHARE_JOIN_LIMIT = 20;

/** Мс. */
export const SHARE_JOIN_WINDOW_MS = 10 * 60_000;

/** Больше адресов не держим: самые старые окна выкидываются. */
const MAX_TRACKED = 10_000;

type FixedWindowLimiter = {
  readonly blocked: (key: string) => boolean;
  readonly hit: (key: string) => void;
};

const makeFixedWindowLimiter = (
  limit: number,
  windowMs: number,
  now: () => number,
): FixedWindowLimiter => {
  const windows = new Map<string, { start: number; count: number }>();
  const current = (key: string) => {
    const entry = windows.get(key);
    if (entry === undefined) return undefined;
    if (now() - entry.start >= windowMs) {
      windows.delete(key);
      return undefined;
    }
    return entry;
  };
  return {
    blocked: (key) => (current(key)?.count ?? 0) >= limit,
    hit: (key) => {
      const entry = current(key);
      if (entry !== undefined) {
        entry.count += 1;
        return;
      }
      if (windows.size >= MAX_TRACKED) {
        const oldest = windows.keys().next().value;
        if (oldest !== undefined) windows.delete(oldest);
      }
      windows.set(key, { start: now(), count: 1 });
    },
  };
};

export type ShareMissLimiter = {
  readonly blocked: (ip: string) => boolean;
  readonly miss: (ip: string) => void;
};

export const makeShareMissLimiter = (
  now: () => number = Date.now,
): ShareMissLimiter => {
  const limiter = makeFixedWindowLimiter(
    SHARE_MISS_LIMIT,
    SHARE_MISS_WINDOW_MS,
    now,
  );
  return { blocked: limiter.blocked, miss: limiter.hit };
};

export type ShareJoinLimiter = {
  readonly blocked: (ip: string) => boolean;
  /** Только новый гость, не повторный вход по живой cookie. */
  readonly join: (ip: string) => void;
};

export const makeShareJoinLimiter = (
  now: () => number = Date.now,
): ShareJoinLimiter => {
  const limiter = makeFixedWindowLimiter(
    SHARE_JOIN_LIMIT,
    SHARE_JOIN_WINDOW_MS,
    now,
  );
  return { blocked: limiter.blocked, join: limiter.hit };
};

/** nginx перезаписывает `X-Real-IP` = `$remote_addr`, подделать нельзя. Без nginx — общий ключ. */
export const clientIp = (
  headers: Readonly<Record<string, string | undefined>>,
) => headers["x-real-ip"]?.trim() || "unknown";
