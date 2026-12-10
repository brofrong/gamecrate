// Адрес iframe стрима (спека «Ссылка на сессию» §5): клиент Selkies читает токен только из
// `?token=` (cookie и `Authorization` браузера прокси режет); гость-зритель подключается с
// `#shared`, иначе Selkies считает его вторым владельцем и выбивает остальных. Гость с местом
// геймпада (2–4) — с `#player<N>`: так Selkies отдаёт его геймпад в этот слот.

/**
 * `/stream/<id>/`; с токеном (защищённая сессия) — `?token=<экранированный>`; у зрителя ещё
 * `#shared`, а у зрителя с местом геймпада `slot` — `#player<slot>`. Один и тот же адрес и для
 * первой загрузки, и для повтора после 5xx.
 */
export const streamFrameSrc = (
  sessionId: string,
  token: string | null,
  viewer: boolean,
  slot: number | null = null,
): string =>
  `/stream/${sessionId}/${token === null ? "" : `?token=${encodeURIComponent(token)}`}${viewer ? (slot !== null ? `#player${slot}` : "#shared") : ""}`;
