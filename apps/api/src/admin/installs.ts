// Api только ставит `cancel_requested_at`; отмену выполняет оркестратор.
import {
  Db,
  games,
  type InstallJobState,
  installJobs,
  type InstallStage as DbInstallStage,
  isActiveInstallJob,
  sessions,
  user,
} from "@cg/db";
import { type AdminInstall, type AdminInstalls } from "@cg/rpc";
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { Effect } from "effect";

const recentInstallStates: Array<InstallJobState> = ["done", "failed"];

/** Те же значения, что у `admin.sessions.list`. */
const recentWindowMs = 7 * 24 * 60 * 60 * 1000;
const recentLimit = 50;

const installColumns = {
  id: installJobs.id,
  appId: installJobs.appId,
  gameName: games.name,
  userName: user.name,
  workerId: installJobs.workerId,
  state: installJobs.state,
  stage: installJobs.stage,
  bytesDownloaded: installJobs.bytesDownloaded,
  bytesTotal: installJobs.bytesTotal,
  error: installJobs.error,
  cancelRequestedAt: installJobs.cancelRequestedAt,
  createdAt: installJobs.createdAt,
  updatedAt: installJobs.updatedAt,
  // Должно совпадать с `waitersOf` в
  // `apps/orchestrator/src/installs/InstallRepo.ts`.
  waitingSessions: sql<number>`(select count(*)::int from ${sessions} where ${sessions.installJobId} = ${installJobs.id} and ${sessions.state} = 'installing')`,
};

type InstallRow = {
  readonly id: string;
  readonly appId: number;
  readonly gameName: string;
  readonly userName: string;
  readonly workerId: string | null;
  readonly state: InstallJobState;
  readonly stage: DbInstallStage | null;
  readonly bytesDownloaded: number | null;
  readonly bytesTotal: number | null;
  readonly error: string | null;
  readonly cancelRequestedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly waitingSessions: number;
};

const toAdminInstall = (row: InstallRow): AdminInstall => ({
  id: row.id,
  appId: row.appId,
  gameName: row.gameName,
  userName: row.userName,
  workerId: row.workerId,
  state: row.state,
  stage: row.stage,
  bytesDownloaded: row.bytesDownloaded,
  bytesTotal: row.bytesTotal,
  error: row.error,
  cancelRequested: row.cancelRequestedAt !== null,
  waitingSessions: row.waitingSessions,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const listInstalls = (
  now: Date,
): Effect.Effect<AdminInstalls, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;

    const activeRows = yield* db
      .select(installColumns)
      .from(installJobs)
      .innerJoin(games, eq(installJobs.appId, games.appId))
      .innerJoin(user, eq(installJobs.userId, user.id))
      .where(isActiveInstallJob)
      .orderBy(asc(installJobs.createdAt));

    const recentCutoff = new Date(now.getTime() - recentWindowMs);
    const recentRows = yield* db
      .select(installColumns)
      .from(installJobs)
      .innerJoin(games, eq(installJobs.appId, games.appId))
      .innerJoin(user, eq(installJobs.userId, user.id))
      .where(
        and(
          inArray(installJobs.state, recentInstallStates),
          gte(installJobs.updatedAt, recentCutoff),
        ),
      )
      .orderBy(desc(installJobs.updatedAt))
      .limit(recentLimit);

    return {
      active: activeRows.map(toAdminInstall),
      recent: recentRows.map(toAdminInstall),
    };
  }).pipe(Effect.orDie);

/**
 * По пометке оркестратор проваливает `queued` сам, а для `running` шлёт агенту
 * `CancelInstall` (`InstallDispatcher.cancelRequested`). `coalesce` сохраняет
 * время первого запроса.
 */
export const cancelInstall = (
  jobId: string,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(installJobs)
      .set({
        cancelRequestedAt: sql`coalesce(${installJobs.cancelRequestedAt}, ${now.toISOString()}::timestamptz)`,
      })
      .where(
        and(
          eq(installJobs.id, jobId),
          isActiveInstallJob,
        ),
      )
      .returning({ id: installJobs.id });
    return updated.length > 0;
  }).pipe(Effect.orDie);
