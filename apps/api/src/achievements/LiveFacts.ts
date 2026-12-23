// Факты, которые видно только во время игры: кто сейчас рядом и что сейчас в тренде.
import { Db, sessionGuests } from "@cg/db";
import { GUEST_ONLINE_MS } from "@cg/rpc";
import { and, count, eq, gt, isNull } from "drizzle-orm";
import { Effect } from "effect";
import * as AchievementRepo from "./AchievementRepo";
import type { DueSession } from "./AchievementRepo";
import { MINUTE } from "./localTime";

/** Пороги ачивок: точное число гостей хранить незачем. */
const TOGETHER = [3, 10];

/** `trending` — игры топа GameCrate на этот проход. */
export const record = (
  session: DueSession,
  trending: ReadonlySet<number>,
  now: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    if (session.state !== "playing") return;
    const db = yield* Db;
    const [row] = yield* db
      .select({ online: count() })
      .from(sessionGuests)
      .where(
        and(
          eq(sessionGuests.sessionId, session.sessionId),
          isNull(sessionGuests.kickedAt),
          gt(
            sessionGuests.lastSeenAt,
            new Date(now.getTime() - GUEST_ONLINE_MS),
          ),
        ),
      )
      .pipe(Effect.orDie);
    const online = row?.online ?? 0;
    const fact = (kind: AchievementRepo.Fact["kind"], item: string) => ({
      userId: session.userId,
      kind,
      item,
      at: now,
    });
    const minute = Math.floor(now.getTime() / MINUTE);
    yield* AchievementRepo.addFacts([
      ...(online > 0
        ? [fact("guest-minute", `${session.sessionId}:${minute}`)]
        : []),
      ...TOGETHER.filter((guests) => online >= guests).map((guests) =>
        fact("guests-together", String(guests)),
      ),
      ...(trending.has(session.appId)
        ? [fact("trending", String(session.appId))]
        : []),
    ]);
  });
