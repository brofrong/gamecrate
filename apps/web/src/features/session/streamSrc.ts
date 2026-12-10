// Клиент Selkies читает токен только из `?token=` (cookie и `Authorization` браузера прокси
// режет). Зритель — с `#shared`, иначе Selkies считает его вторым владельцем и выбивает
// остальных. Гость с местом геймпада (2–4) — с `#player<N>`: так Selkies отдаёт ему этот слот.

/** Один и тот же адрес и для первой загрузки, и для повтора после 5xx. */
export const streamFrameSrc = (
  sessionId: string,
  token: string | null,
  viewer: boolean,
  slot: number | null = null,
): string =>
  `/stream/${sessionId}/${token === null ? "" : `?token=${encodeURIComponent(token)}`}${viewer ? (slot !== null ? `#player${slot}` : "#shared") : ""}`;
