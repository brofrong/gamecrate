// Лимитёры адреса в этом файле — оба собраны из одного обобщённого счётчика
// «не больше `limit` попаданий на ключ за `windowMs`» ({@link makeFixedWindowLimiter}):
//
// - Промахи по коду ссылки: код короткий (6 символов, его можно продиктовать),
//   поэтому подбор сдерживается здесь. Адрес, набравший {@link SHARE_MISS_LIMIT}
//   неизвестных кодов за {@link SHARE_MISS_WINDOW_MS}, до конца окна получает
//   «ссылка не действует» на любой код, даже на верный: подбирающий не
//   отличит попадание от промаха.
// - Новые гости по ссылке (финальная волна, F1): числа гостей по одной ссылке
//   владелец просил не ограничивать (2026-12-09) — но ссылку легко прочитать
//   и дёргать `/join` скриптом без браузера (`Origin` подделывается), а
//   каждый такой вход заводит строку гостя, токен Selkies и пересборку
//   таблицы доступа агентом — нагрузка пропорциональна числу входов, а не
//   людей. Лимит — на НОВЫХ гостей: повторный вход с живой cookie той же
//   сессии не отказывается и не считается (см. `ShareRepo.join`), только
//   заведение новой строки. {@link SHARE_JOIN_LIMIT} за {@link
//   SHARE_JOIN_WINDOW_MS} — люди за одним NAT (офис, дом) редко заходят по
//   одной ссылке чаще, чем это.
//
// Счётчики в памяти процесса api — после рестарта начинаются заново, этого достаточно.

/** Сколько неизвестных кодов можно попробовать с одного адреса за окно. */
export const SHARE_MISS_LIMIT = 30;

/** Окно лимита промахов (мс). */
export const SHARE_MISS_WINDOW_MS = 10 * 60_000;

/** Сколько новых гостей можно завести с одного адреса за окно (а не повторных входов). */
export const SHARE_JOIN_LIMIT = 20;

/** Окно лимита новых гостей (мс). */
export const SHARE_JOIN_WINDOW_MS = 10 * 60_000;

/** Больше адресов не держим: самые старые окна выкидываются. */
const MAX_TRACKED = 10_000;

type FixedWindowLimiter = {
  /** Ключ уже набрал `limit` попаданий в текущем окне. */
  readonly blocked: (key: string) => boolean;
  /** Учесть попадание (промах по коду или новый гость). */
  readonly hit: (key: string) => void;
};

/** Общий счётчик «не больше `limit` попаданий на ключ за `windowMs`», см. комментарий файла. */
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
  /** Адрес уже исчерпал промахи в текущем окне. */
  readonly blocked: (ip: string) => boolean;
  /** Учесть промах (неизвестный или кривой код). */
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
  /** Адрес уже исчерпал новых гостей в текущем окне — новому (не повторному) входу отказываем. */
  readonly blocked: (ip: string) => boolean;
  /** Учесть НОВОГО гостя (не повторный вход по живой cookie этой же сессии). */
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

/**
 * Адрес клиента: nginx перед api ставит `X-Real-IP` = `$remote_addr`
 * (перезаписывает, подделать нельзя). Без nginx (dev, тесты) — общий ключ.
 */
export const clientIp = (
  headers: Readonly<Record<string, string | undefined>>,
) => headers["x-real-ip"]?.trim() || "unknown";
