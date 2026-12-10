// Токены серверов и коды подключения: выдаёт api, проверяет оркестратор, поэтому
// здесь, а не в `apps/api`. В БД только SHA-256 hex; сам секрет виден один раз, при выдаче.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { Effect, Option } from "effect";
import { Db } from "./Db";
import { workerCredentials } from "./schema";

export const sha256Hex = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/**
 * Единственное определение «действующего токена»: здесь, а не в `WorkerAuth`,
 * потому что хаб не может зависеть от `WorkerAuth` (его проверка отзыва сама
 * зависит от хаба).
 */
export const workerOfTokenHash = (
  tokenHash: string,
): Effect.Effect<Option.Option<string>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ workerId: workerCredentials.workerId })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.tokenHash, tokenHash),
          isNull(workerCredentials.revokedAt),
        ),
      );
    return Option.fromNullishOr(row?.workerId);
  }).pipe(Effect.orDie);

/** `cgw_` + 43 символа base64url (32 случайных байта). */
export const newWorkerToken = (): string =>
  `cgw_${randomBytes(32).toString("base64url")}`;

/** Без легко путаемых при ручном наборе `0`/`O`, `1`/`I`. */
const ENROLL_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ENROLL_CODE_LENGTH = 24;

export const ENROLL_CODE_TTL_MS = 86_400_000;

/**
 * Rejection sampling, а не голый `byte % length`: при длине алфавита не делителе
 * 256 частоты символов сместились бы. Сейчас 32 делит 256, но код на это не завязан.
 */
export const newEnrollCode = (): string => {
  const limit =
    Math.floor(256 / ENROLL_CODE_ALPHABET.length) * ENROLL_CODE_ALPHABET.length;
  let code = "";
  while (code.length < ENROLL_CODE_LENGTH) {
    for (const byte of randomBytes(ENROLL_CODE_LENGTH - code.length)) {
      if (byte >= limit) continue;
      code += ENROLL_CODE_ALPHABET[byte % ENROLL_CODE_ALPHABET.length];
      if (code.length === ENROLL_CODE_LENGTH) break;
    }
  }
  return code;
};

/** `workers.id`, он же `WORKER_ID` в конфиге агента. */
export const WORKER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;

/** `regions.code`, например `spb`. */
export const REGION_CODE_PATTERN = /^[a-z][a-z0-9-]{1,15}$/;
