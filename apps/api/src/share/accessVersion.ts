// Общая для сторон владельца и гостя правка доступа: любое изменение
// состава или прав гостей бьёт версию доступа сессии.
import { Db, sessions } from "@cg/db";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";

/** `sessions.access_version = access_version + 1` — общее выражение правок доступа. */
export const bumpAccessVersion = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(sessions)
      .set({ accessVersion: sql`${sessions.accessVersion} + 1` })
      .where(eq(sessions.id, sessionId));
  });
