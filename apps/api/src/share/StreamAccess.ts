// Прокси стрима: кто открывает стрим сессии и с каким токеном идти к Selkies.
import { Db, sessionGuests, sessions } from "@cg/db";
import { isSessionId } from "@cg/rpc";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { isActive } from "../session/SessionRepo";
import type { GuestCookie } from "./guestCookie";
import { guestByCookie } from "./ShareGuest";

/** Доступ к стриму сессии: адрес Selkies из БД и токен человека для Selkies. */
export type StreamAccess = {
  readonly streamUrl: string;
  /** `Authorization: Bearer` и `client_token` HELLO; `null` — незащищённая сессия, как раньше. */
  readonly bearer: string | null;
  /**
   * Гость: его место геймпада в базе (`slot`, 2–4 или `null` — без места);
   * прокси пускает в HELLO только это место, иначе `client_slot: -1`.
   * Владелец — `null` (его HELLO не трогается).
   */
  readonly guest: { readonly slot: number | null } | null;
};

/**
 * Кто открывает стрим сессии `sessionId` (спека «Ссылка на сессию» §5).
 * Сначала владелец активной сессии с готовым стримом (`userId` — Better
 * Auth): его `stream_token`, если стрим защищён, иначе `bearer: null` (как
 * до «Поделиться»). Иначе гость этой сессии по cookie `cg_guest` (секрет
 * совпал — `guestByCookie`), не выгнан, ссылка не отозвана (`share_code` не
 * `null`), стрим защищён — его собственный `stream_token`. Вошедший на сайт
 * не владелец с cookie гостя пускается как этот гость. Иначе `null` (403).
 * Ничего не пишет (ни `client_seen_at`, ни `last_seen_at` гостя).
 */
export const streamAccessOf = (
  userId: string | null,
  cookie: GuestCookie | null,
  sessionId: string,
): Effect.Effect<StreamAccess | null, never, Db> =>
  Effect.gen(function* () {
    if (!isSessionId(sessionId)) return null;
    const db = yield* Db;
    const [row] = yield* db
      .select({
        userId: sessions.userId,
        streamUrl: sessions.streamUrl,
        streamToken: sessions.streamToken,
        streamProtected: sessions.streamProtected,
        shareCode: sessions.shareCode,
      })
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), isActive));
    if (row === undefined || row.streamUrl === null) return null;
    if (userId !== null && row.userId === userId)
      return {
        streamUrl: row.streamUrl,
        bearer: row.streamProtected ? row.streamToken : null,
        guest: null,
      };
    if (cookie === null || !row.streamProtected || row.shareCode === null)
      return null;
    const guest = yield* guestByCookie(cookie);
    if (guest === null || guest.sessionId !== sessionId) return null;
    const [guestRow] = yield* db
      .select({
        streamToken: sessionGuests.streamToken,
        kickedAt: sessionGuests.kickedAt,
        slot: sessionGuests.slot,
      })
      .from(sessionGuests)
      .where(eq(sessionGuests.id, guest.id));
    if (guestRow === undefined || guestRow.kickedAt !== null) return null;
    return {
      streamUrl: row.streamUrl,
      bearer: guestRow.streamToken,
      guest: { slot: guestRow.slot },
    };
  }).pipe(Effect.orDie);
