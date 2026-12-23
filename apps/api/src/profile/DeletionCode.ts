// Код удаления аккаунта из письма: одна строка на пользователя в `verification` Better Auth.
import { Db, sha256Hex, verification } from "@cg/db";
import { eq } from "drizzle-orm";
import { Duration, Effect } from "effect";

const CODE_TTL = Duration.minutes(10);
/** Чаще письма не шлём: повторный запрос отвечает так же, действует прежний код. */
const RESEND_AFTER = Duration.seconds(30);
const MAX_ATTEMPTS = 3;

export const deletionCodeId = (userId: string) => `delete-account:${userId}`;

const hashOf = (userId: string, code: string) => sha256Hex(`${userId}:${code}`);

const newCode = () =>
  String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(
    6,
    "0",
  );

/** Новый код или `null`: прежний отправлен только что. `value` — `<хеш>:<неверных попыток>`. */
export const issue = (
  userId: string,
  now: Date,
): Effect.Effect<string | null, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const identifier = deletionCodeId(userId);
    const [last] = yield* db
      .select({ createdAt: verification.createdAt })
      .from(verification)
      .where(eq(verification.identifier, identifier));
    if (
      last !== undefined &&
      now.getTime() - last.createdAt.getTime() < Duration.toMillis(RESEND_AFTER)
    )
      return null;
    const code = newCode();
    yield* db.transaction((tx) =>
      Effect.gen(function* () {
        yield* tx
          .delete(verification)
          .where(eq(verification.identifier, identifier));
        yield* tx.insert(verification).values({
          id: crypto.randomUUID(),
          identifier,
          value: `${hashOf(userId, code)}:0`,
          expiresAt: new Date(now.getTime() + Duration.toMillis(CODE_TTL)),
          createdAt: now,
        });
      }),
    );
    return code;
  }).pipe(Effect.orDie);

/** Письмо не ушло: без строки следующий запрос отправит код сразу. */
export const forget = (userId: string): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .delete(verification)
      .where(eq(verification.identifier, deletionCodeId(userId)));
  }).pipe(Effect.orDie);

/** Верный код остаётся в силе: удаление могло отказать, а его строку сотрёт оно само. */
export const check = (
  userId: string,
  code: string,
  now: Date,
): Effect.Effect<"ok" | "wrong" | "expired", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction((tx) =>
      Effect.gen(function* () {
        const [row] = yield* tx
          .select({
            id: verification.id,
            value: verification.value,
            expiresAt: verification.expiresAt,
          })
          .from(verification)
          .where(eq(verification.identifier, deletionCodeId(userId)))
          .for("update");
        if (row === undefined || row.expiresAt <= now)
          return "expired" as const;
        const [hash, failed] = row.value.split(":");
        const attempts = Number(failed);
        if (attempts >= MAX_ATTEMPTS) return "expired" as const;
        if (hash === hashOf(userId, code)) return "ok" as const;
        yield* tx
          .update(verification)
          .set({ value: `${hash}:${attempts + 1}` })
          .where(eq(verification.id, row.id));
        return "wrong" as const;
      }),
    );
  }).pipe(Effect.orDie);
