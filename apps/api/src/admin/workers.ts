import {
  archivedCloudWorkerIds,
  cloudWorkerIds,
  Db,
  games,
  sessions,
  user,
  workerCredentials,
  workers,
} from "@cg/db";
import { type AdminSession, type AdminWorker, WORKER_ONLINE_MS } from "@cg/rpc";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { isUuid, violatedConstraint } from "../dbErrors";
import { isActive } from "../session/SessionRepo";
import { toAdminSession } from "./sessions";
import { WORKERS_REGION_FK_CONSTRAINT } from "./workerEnroll";

/**
 * Условие активности сессии стоит в `on` у `left join`, чтобы воркер без сессий
 * не пропал. `worker_credentials` — 1:1 по первичному ключу и строк не размножает.
 */
const workerColumns = {
  id: workers.id,
  publicIp: workers.publicIp,
  slots: workers.slots,
  roles: workers.roles,
  draining: workers.draining,
  classId: workers.classId,
  regionId: workers.regionId,
  hardware: workers.hardware,
  versions: workers.versions,
  stats: workers.stats,
  statsAt: workers.statsAt,
  lastSeenAt: workers.lastSeenAt,
  tokenHash: workerCredentials.tokenHash,
  revokedAt: workerCredentials.revokedAt,
  enrollCodeHash: workerCredentials.enrollCodeHash,
  enrollExpiresAt: workerCredentials.enrollExpiresAt,
  sessionId: sessions.id,
  sessionUserId: sessions.userId,
  sessionUserName: user.name,
  sessionAppId: sessions.appId,
  sessionGameName: games.name,
  sessionWorkerId: sessions.workerId,
  sessionSlot: sessions.slot,
  sessionState: sessions.state,
  sessionStage: sessions.stage,
  sessionCreatedAt: sessions.createdAt,
  sessionEndedAt: sessions.endedAt,
  sessionLastInputAt: sessions.lastInputAt,
  sessionFailReason: sessions.failReason,
  sessionQueuePosition: sessions.queuePosition,
  sessionSteamDialog: sessions.steamDialogTitle,
};

/**
 * Воркер удалённого облачного сервера скрыт (он в архиве облака), но если вдруг
 * присылает статистику — показывается: значит, данные о сервере неверны.
 */
export const listWorkers = (
  now: Date,
): Effect.Effect<Array<AdminWorker>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const cloudIds = yield* cloudWorkerIds();
    const archivedIds = yield* archivedCloudWorkerIds();
    const rows = yield* db
      .select(workerColumns)
      .from(workers)
      .leftJoin(workerCredentials, eq(workerCredentials.workerId, workers.id))
      .leftJoin(sessions, and(eq(sessions.workerId, workers.id), isActive))
      .leftJoin(games, eq(sessions.appId, games.appId))
      .leftJoin(user, eq(sessions.userId, user.id))
      // Без `sessions.slot` сессии прыгали бы между опросами админки.
      .orderBy(workers.id, sessions.slot);

    // Сессии копятся в отдельной карте: поле `sessions` в схеме — `ReadonlyArray`.
    const byId = new Map<string, Omit<AdminWorker, "sessions">>();
    const sessionsById = new Map<string, Array<AdminSession>>();
    for (const row of rows) {
      if (!byId.has(row.id)) {
        const online =
          row.statsAt !== null &&
          now.getTime() - row.statsAt.getTime() < WORKER_ONLINE_MS;
        if (archivedIds.has(row.id) && !online) continue;
        byId.set(row.id, {
          id: row.id,
          publicIp: row.publicIp,
          slots: row.slots,
          roles: row.roles as AdminWorker["roles"],
          online,
          lastSeenAt: (row.statsAt ?? row.lastSeenAt)?.toISOString() ?? null,
          draining: row.draining,
          classId: row.classId,
          regionId: row.regionId,
          enrolled: row.tokenHash !== null && row.revokedAt === null,
          pendingCode:
            row.enrollCodeHash !== null &&
            row.enrollExpiresAt !== null &&
            row.enrollExpiresAt.getTime() > now.getTime()
              ? { expiresAt: row.enrollExpiresAt.toISOString() }
              : null,
          hardware: row.hardware,
          versions: row.versions,
          stats: row.stats,
          cloud: cloudIds.has(row.id),
        });
        sessionsById.set(row.id, []);
      }
      if (row.sessionId !== null) {
        sessionsById.get(row.id)?.push(
          toAdminSession({
            id: row.sessionId,
            userId: row.sessionUserId as string,
            userName: row.sessionUserName as string,
            appId: row.sessionAppId as number,
            gameName: row.sessionGameName as string,
            workerId: row.sessionWorkerId,
            slot: row.sessionSlot,
            state: row.sessionState as NonNullable<typeof row.sessionState>,
            stage: row.sessionStage,
            createdAt: row.sessionCreatedAt as Date,
            endedAt: row.sessionEndedAt,
            lastInputAt: row.sessionLastInputAt,
            failReason: row.sessionFailReason,
            queuePosition: row.sessionQueuePosition,
            steamDialogTitle: row.sessionSteamDialog,
          }),
        );
      }
    }
    return Array.from(byId.entries()).map(([id, worker]) => ({
      ...worker,
      sessions: sessionsById.get(id) ?? [],
    }));
  }).pipe(Effect.orDie);

/** Уже идущие сессии и установки не трогает. */
export const setDraining = (
  workerId: string,
  draining: boolean,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(workers)
      .set({ draining })
      .where(eq(workers.id, workerId))
      .returning({ id: workers.id });
    return updated.length > 0;
  }).pipe(Effect.orDie);

/** Воркер без класса (`null`) сессий не берёт. */
export const setClass = (
  workerId: string,
  classId: string | null,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(workers)
      .set({ classId })
      .where(eq(workers.id, workerId))
      .returning({ id: workers.id });
    return updated.length > 0;
  }).pipe(Effect.orDie);

/** Удалённый регион ловится по нарушению FK на самом `update`. */
export const setRegion = (
  workerId: string,
  regionId: string | null,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    if (regionId !== null && !isUuid(regionId)) return false;
    const db = yield* Db;
    return yield* db
      .update(workers)
      .set({ regionId })
      .where(eq(workers.id, workerId))
      .returning({ id: workers.id })
      .pipe(
        Effect.map((updated) => updated.length > 0),
        Effect.catch((error) =>
          violatedConstraint(error) === WORKERS_REGION_FK_CONSTRAINT
            ? Effect.succeed(false)
            : Effect.die(error),
        ),
      );
  }).pipe(Effect.orDie);
