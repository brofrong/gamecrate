// Лимит промахов по коду ссылки: код короткий (6 символов, его можно
// продиктовать), поэтому подбор сдерживается здесь. Адрес, набравший
// {@link SHARE_MISS_LIMIT} неизвестных кодов за {@link SHARE_MISS_WINDOW_MS},
// до конца окна получает «ссылка не действует» на любой код, даже на верный:
// подбирающий не отличит попадание от промаха. Счётчик в памяти процесса api —
// после рестарта начинается заново, этого достаточно.

/** Сколько неизвестных кодов можно попробовать с одного адреса за окно. */
export const SHARE_MISS_LIMIT = 30;

/** Окно лимита промахов (мс). */
export const SHARE_MISS_WINDOW_MS = 10 * 60_000;

/** Больше адресов не держим: самые старые окна выкидываются. */
const MAX_TRACKED = 10_000;

export type ShareMissLimiter = {
  /** Адрес уже исчерпал промахи в текущем окне. */
  readonly blocked: (ip: string) => boolean;
  /** Учесть промах (неизвестный или кривой код). */
  readonly miss: (ip: string) => void;
};

export const makeShareMissLimiter = (
  now: () => number = Date.now,
): ShareMissLimiter => {
  const windows = new Map<string, { start: number; count: number }>();
  const current = (ip: string) => {
    const entry = windows.get(ip);
    if (entry === undefined) return undefined;
    if (now() - entry.start >= SHARE_MISS_WINDOW_MS) {
      windows.delete(ip);
      return undefined;
    }
    return entry;
  };
  return {
    blocked: (ip) => (current(ip)?.count ?? 0) >= SHARE_MISS_LIMIT,
    miss: (ip) => {
      const entry = current(ip);
      if (entry !== undefined) {
        entry.count += 1;
        return;
      }
      if (windows.size >= MAX_TRACKED) {
        const oldest = windows.keys().next().value;
        if (oldest !== undefined) windows.delete(oldest);
      }
      windows.set(ip, { start: now(), count: 1 });
    },
  };
};

/**
 * Адрес клиента: nginx перед api ставит `X-Real-IP` = `$remote_addr`
 * (перезаписывает, подделать нельзя). Без nginx (dev, тесты) — общий ключ.
 */
export const clientIp = (headers: Readonly<Record<string, string | undefined>>) =>
  headers["x-real-ip"]?.trim() || "unknown";
