// Входы пользователя на сайте. Свои запросы вместо `/list-sessions` Better Auth: тот отдаёт
// токены сессий и отказывает, если вход старше суток.
import { Db, session, user } from "@cg/db";
import type { ProfileView } from "@cg/rpc";
import { getSessionCookie } from "better-auth/cookies";
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { Effect } from "effect";

/**
 * Токен сессии из cookie (`<токен>.<подпись>`). Подпись здесь не сверяем: пользователя уже
 * проверил `AuthMiddleware`, а запросы ниже ищут токен только среди его сессий.
 */
export const sessionToken = (cookie: string | undefined): string | null => {
  if (cookie === undefined) return null;
  const value = getSessionCookie(new Headers({ cookie }));
  return value?.split(".")[0] || null;
};

export const profileView = (
  userId: string,
  token: string | null,
  now: Date,
): Effect.Effect<ProfileView, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [owner] = yield* db
      .select({ createdAt: user.createdAt })
      .from(user)
      .where(eq(user.id, userId));
    const rows = yield* db
      .select()
      .from(session)
      .where(and(eq(session.userId, userId), gt(session.expiresAt, now)))
      .orderBy(desc(session.updatedAt));
    const devices = rows.map((row) => ({
      id: row.id,
      userAgent: row.userAgent || null,
      ipAddress: row.ipAddress || null,
      lastSeenAt: row.updatedAt.toISOString(),
      current: row.token === token,
    }));
    return {
      memberSince: (owner?.createdAt ?? now).toISOString(),
      devices: [
        ...devices.filter((device) => device.current),
        ...devices.filter((device) => !device.current),
      ],
    };
  }).pipe(Effect.orDie);

export const signOutDevice = (
  userId: string,
  id: string,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .delete(session)
      .where(and(eq(session.userId, userId), eq(session.id, id)));
  }).pipe(Effect.orDie);

/** Токен текущей сессии неизвестен — закрываются все: лишний вход опаснее повторного. */
export const signOutOthers = (
  userId: string,
  token: string | null,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .delete(session)
      .where(
        and(
          eq(session.userId, userId),
          token === null ? undefined : ne(session.token, token),
        ),
      );
  }).pipe(Effect.orDie);
