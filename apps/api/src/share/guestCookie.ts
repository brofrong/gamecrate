// `cg_guest=<id session_guests>.<секрет>`: секрет base64url без `.`/`;`, поэтому режется
// по первой точке без экранирования. В базе только `sha256Hex` секрета, сам секрет —
// только в cookie гостя и в ответе `POST /api/share/:code/join`.
import { GUEST_COOKIE } from "@cg/rpc";

export type GuestCookie = { readonly guestId: string; readonly secret: string };

/** Секунды (полгода): по ней узнаём друга в следующей игре. В чужую сессию она не пускает. */
const GUEST_COOKIE_MAX_AGE = 180 * 24 * 60 * 60;

/** `null` — нет `cg_guest` или значение не `<id>.<секрет>` с непустыми частями. */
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
 * `Secure` — прод всегда за HTTPS; `SameSite=Lax` — как у Better Auth. С истёкшей cookie
 * гость заново входит по той же ссылке, если она ещё жива.
 */
export const guestSetCookie = (guestId: string, secret: string): string =>
  `${GUEST_COOKIE}=${guestId}.${secret}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${GUEST_COOKIE_MAX_AGE}`;
