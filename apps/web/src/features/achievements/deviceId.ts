const STORAGE_KEY = "cg.device.v1";
const FORMAT = /^[\w-]{8,64}$/;

/**
 * Случайный номер этого браузера: по нему отличаем устройства, модели не узнаём. `null` —
 * хранилище закрыто. `crypto.randomUUID` не годится: без https его нет.
 */
export const deviceId = (): string | null => {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved !== null && FORMAT.test(saved)) return saved;
    const fresh = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    window.localStorage.setItem(STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return null;
  }
};
