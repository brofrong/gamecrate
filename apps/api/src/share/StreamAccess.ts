import { Db, sessionGuests, sessions } from "@cg/db";
import { isSessionId } from "@cg/rpc";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { isActive } from "../session/SessionRepo";
import type { GuestCookie } from "./guestCookie";
import { guestByCookie } from "./ShareGuest";

export type StreamAccess = {
  readonly streamUrl: string;
  /** `Authorization: Bearer` и `client_token` HELLO; `null` — незащищённая сессия. */
  readonly bearer: string | null;
  /** `null` — владелец (HELLO не трогается); `slot` гостя — 2–4 или `null` без места. */
  readonly guest: { readonly slot: number | null } | null;
};

/**
 * Гость пускается только в защищённую сессию с неотозванной ссылкой; вошедший на сайт
 * не владелец с cookie гостя — как этот гость. `null` — 403. Ничего не пишет.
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
