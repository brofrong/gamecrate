// Любое изменение состава или прав гостей обязано поднять версию доступа сессии:
// по ней оркестратор синхронизирует доступ к стриму (`syncAccess`).
import { Db, sessions } from "@cg/db";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";

export const bumpAccessVersion = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(sessions)
      .set({ accessVersion: sql`${sessions.accessVersion} + 1` })
      .where(eq(sessions.id, sessionId));
  });
