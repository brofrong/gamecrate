// Код подключения и токен видны только в момент выдачи: в БД остаётся лишь
// SHA-256 (`sha256Hex`). Нарушения ограничений различаются по имени constraint'а
// на самой записи, а не отдельным `select`.
import {
  Db,
  ENROLL_CODE_TTL_MS,
  newEnrollCode,
  sha256Hex,
  WORKER_ID_PATTERN,
  workerCredentials,
  workers,
} from "@cg/db";
import { eq } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { isUuid, violatedConstraint } from "../dbErrors";

/** Первичный ключ без явного имени: так его называет Postgres. */
const WORKERS_PKEY_CONSTRAINT = "workers_pkey";
/** FK `workers.region_id → regions.id` (имя из миграции `multi_server`). */
export const WORKERS_REGION_FK_CONSTRAINT = "workers_region_id_regions_id_fkey";

type EnrollCode = { readonly code: string; readonly expiresAt: string };

/**
 * Существование сервера проверяют вызывающие. `upsert`: у воркеров, заведённых до
 * появления `worker_credentials`, строки может не быть. `token_hash` не трогается:
 * выданный токен действует, пока новый код не обменяли.
 */
const issueEnrollCode = (
  workerId: string,
): Effect.Effect<EnrollCode, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const now = yield* DateTime.nowAsDate;
    const code = newEnrollCode();
    const expiresAt = new Date(now.getTime() + ENROLL_CODE_TTL_MS);
    const enrollCodeHash = sha256Hex(code);
    yield* db
      .insert(workerCredentials)
      .values({ workerId, enrollCodeHash, enrollExpiresAt: expiresAt })
      .onConflictDoUpdate({
        target: workerCredentials.workerId,
        set: { enrollCodeHash, enrollExpiresAt: expiresAt },
      });
    return { code, expiresAt: expiresAt.toISOString() };
  }).pipe(Effect.orDie);

/**
 * Настоящие `publicIp`/`slots` сервер сообщит сам при первом подключении.
 * `insert` воркера во вложенной транзакции (`SAVEPOINT` у `@effect/sql`): после
 * нарушения constraint'а Postgres держит всю транзакцию «в ошибке», и без отката
 * до точки сохранения следующий `insert` или `COMMIT` упал бы с «current
 * transaction is aborted» вместо `"idTaken"`.
 */
export const createWorker = (
  id: string,
  regionId: string,
): Effect.Effect<
  EnrollCode | "idTaken" | "invalid" | "regionNotFound",
  never,
  Db
> =>
  Effect.gen(function* () {
    if (!WORKER_ID_PATTERN.test(id)) return "invalid" as const;
    if (!isUuid(regionId)) return "regionNotFound" as const;
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const created = yield* db
          .transaction(() =>
            db.insert(workers).values({ id, publicIp: "", slots: 0, regionId }),
          )
          .pipe(
            Effect.as("created" as const),
            Effect.catch((error) => {
              const constraint = violatedConstraint(error);
              return constraint === WORKERS_PKEY_CONSTRAINT
                ? Effect.succeed("idTaken" as const)
                : constraint === WORKERS_REGION_FK_CONSTRAINT
                  ? Effect.succeed("regionNotFound" as const)
                  : Effect.die(error);
            }),
          );
        if (created !== "created") return created;
        return yield* issueEnrollCode(id);
      }),
    );
  }).pipe(Effect.orDie);

export const issueCode = (
  workerId: string,
): Effect.Effect<EnrollCode | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [worker] = yield* db
      .select({ id: workers.id })
      .from(workers)
      .where(eq(workers.id, workerId));
    if (worker === undefined) return "notFound" as const;
    return yield* issueEnrollCode(workerId);
  }).pipe(Effect.orDie);

/**
 * По `revoked_at` оркестратор рвёт соединение воркера. `false` — у сервера
 * никогда не было кода и токена (нет строки `worker_credentials`).
 */
export const revoke = (workerId: string): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const now = yield* DateTime.nowAsDate;
    const updated = yield* db
      .update(workerCredentials)
      .set({ tokenHash: null, enrollCodeHash: null, revokedAt: now })
      .where(eq(workerCredentials.workerId, workerId))
      .returning({ workerId: workerCredentials.workerId });
    return updated.length > 0;
  }).pipe(Effect.orDie);
