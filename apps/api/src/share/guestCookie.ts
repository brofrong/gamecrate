// Cookie гостя «Ссылки на сессию» (задача 8): `cg_guest=<id>.<секрет>` —
// `id` строки `session_guests` (uuid) и её секрет (`newGuestSecret()`,
// base64url — без `.`/`;`, поэтому значение режется по первой точке без
// экранирования). В базе хранится только `sha256Hex` секрета
// (`ShareRepo.guestByCookie`), сам секрет — только в этой cookie браузера
// гостя и в ответе `POST /api/share/:code/join`.
import { GUEST_COOKIE } from "@cg/rpc";

export type GuestCookie = { readonly guestId: string; readonly secret: string };

/** Сутки — `Max-Age` cookie гостя (спека «Ссылка на сессию» §4). */
const GUEST_COOKIE_MAX_AGE = 24 * 60 * 60;

/**
 * Cookie гостя из заголовка `Cookie` запроса (несколько cookie через `; `).
 * Нет заголовка, нет `cg_guest`, или значение не вида `<id>.<секрет>`
 * (обе части непустые) — `null`.
 */
export const parseGuestCookie = (
  cookieHeader: string | null,
): GuestCookie | null => {
  if (cookieHeader === null) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name !== GUEST_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    const dot = value.indexOf(".");
    if (dot <= 0 || dot === value.length - 1) return null;
    return { guestId: value.slice(0, dot), secret: value.slice(dot + 1) };
  }
  return null;
};

/**
 * Заголовок `Set-Cookie` для входа гостя: ровно эти атрибуты (спека «Ссылка
 * на сессию» §4) — `HttpOnly` (недоступна скрипту сайта), `Secure` (только
 * HTTPS — прод всегда за ним), `SameSite=Lax` (как cookie Better Auth),
 * `Path=/`, `Max-Age=86400` (сутки; гость с истёкшей cookie просто не найден
 * `guestByCookie` — заново входит по той же ссылке, если она ещё жива).
 */
export const guestSetCookie = (guestId: string, secret: string): string =>
  `${GUEST_COOKIE}=${guestId}.${secret}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${GUEST_COOKIE_MAX_AGE}`;
