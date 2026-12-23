// Удаление аккаунта со всеми данными. Почти всё уходит каскадом от `user`; здесь то, что
// каскад не достаёт: сессии и чужие ссылки на установки, токен Epic и профили в S3 с копиями на серверах.
import {
  Db,
  epicAccounts,
  epicRevocations,
  holdsSlot,
  installJobs,
  isActive,
  isActiveInstallJob,
  profileDeletions,
  sessions,
  user,
  verification,
} from "@cg/db";
import type { DeletionBlocked } from "@cg/rpc";
import { and, eq, inArray, or } from "drizzle-orm";
import { Effect } from "effect";
import { deletionCodeId } from "./DeletionCode";

type Blocked = DeletionBlocked["reason"];

/**
 * Удерживаемый слот считается игрой: после конца сессии агент ещё выгружает профиль. Идущая
 * установка — тоже: её контейнер держит вход игрока, а строку могут ждать чужие сессии.
 */
const blockedIn = (db: Pick<Db["Service"], "select">, userId: string) =>
  Effect.gen(function* () {
    const [playing] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), or(isActive, holdsSlot)))
      .limit(1);
    if (playing !== undefined) return "session" as const;
    const [installing] = yield* db
      .select({ id: installJobs.id })
      .from(installJobs)
      .where(and(eq(installJobs.userId, userId), isActiveInstallJob))
      .limit(1);
    return installing === undefined ? null : ("install" as const);
  });

/** Проверка до письма; окончательная — в транзакции `deleteAccount`. */
export const blockedBy = (
  userId: string,
): Effect.Effect<Blocked | null, never, Db> =>
  Db.use((db) => blockedIn(db, userId)).pipe(Effect.orDie);

/** `null` — удалён (или его уже не было). */
export const deleteAccount = (
  userId: string,
): Effect.Effect<Blocked | null, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction((tx) =>
      Effect.gen(function* () {
        // Замок на `user` не даёт вставить сессию между проверкой и удалением: её внешний ключ
        // ждёт конца транзакции.
        const [owner] = yield* tx
          .select({ id: user.id })
          .from(user)
          .where(eq(user.id, userId))
          .for("update");
        if (owner === undefined) return null;
        const blocked = yield* blockedIn(tx, userId);
        if (blocked !== null) return blocked;

        const epic = yield* tx
          .select({
            accountId: epicAccounts.accountId,
            sealed: epicAccounts.sealed,
          })
          .from(epicAccounts)
          .where(eq(epicAccounts.userId, userId));
        if (epic.length > 0)
          yield* tx
            .insert(epicRevocations)
            .values(epic.map((row) => ({ userId, ...row })));
        yield* tx
          .insert(profileDeletions)
          .values({ userId })
          .onConflictDoNothing();
        // Установку, начатую этим игроком, могла ждать чужая сессия, а у ссылки на неё нет каскада.
        yield* tx
          .update(sessions)
          .set({ installJobId: null })
          .where(
            inArray(
              sessions.installJobId,
              tx
                .select({ id: installJobs.id })
                .from(installJobs)
                .where(eq(installJobs.userId, userId)),
            ),
          );
        yield* tx
          .delete(verification)
          .where(eq(verification.identifier, deletionCodeId(userId)));
        // Сессии — отдельной командой до `user`: у `play_segments.user_id` каскада нет, эти строки
        // уходят только вслед за сессиями.
        yield* tx.delete(sessions).where(eq(sessions.userId, userId));
        yield* tx.delete(user).where(eq(user.id, userId));
        return null;
      }),
    );
  }).pipe(Effect.orDie);
