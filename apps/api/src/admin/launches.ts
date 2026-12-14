// Статистика «Запуски»: время от нажатия «Играть» до окна игры по фазам и этапам.
import {
  cloudServers,
  Db,
  games,
  installJobs,
  installStageMarks,
  sessions,
  sessionStageMarks,
  sessionStateMarks,
  user,
} from "@cg/db";
import {
  type AdminLaunch,
  type AdminLaunches,
  type AdminLaunchesQuery,
  EGS_APP_ID_MAX,
  EGS_APP_ID_MIN,
  OWN_APP_ID_MIN,
} from "@cg/rpc";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gte,
  inArray,
  lt,
  sql,
  type SQL,
} from "drizzle-orm";
import { Effect } from "effect";
import { type LaunchFacts, launchTimeline, summarize } from "./launchTimeline";

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIOD_MS: Record<AdminLaunchesQuery["period"], number> = {
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
};
const LIST_LIMIT = 50;

const storeFilter = (store: AdminLaunchesQuery["store"]): SQL | undefined => {
  switch (store) {
    case undefined:
      return undefined;
    case "epic":
      return and(
        gte(sessions.appId, EGS_APP_ID_MIN),
        sql`${sessions.appId} <= ${EGS_APP_ID_MAX}`,
      );
    case "own":
      return gte(sessions.appId, OWN_APP_ID_MIN);
    case "steam":
      return lt(sessions.appId, EGS_APP_ID_MIN);
  }
};

const groupBy = <T extends { readonly key: string }>(
  rows: ReadonlyArray<T>,
) => {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const list = map.get(r.key);
    if (list) list.push(r);
    else map.set(r.key, [r]);
  }
  return map;
};

/**
 * В выборку идут только сессии с отметкой создания (триггер ставит её в `created_at`):
 * у сессий до триггера и у тех, что шли во время выкладки, начала нет — фазы не восстановить. Облачный сервер — тот, где сессия
 * оказалась: сервер установки, иначе сервер игры, иначе резерв в очереди.
 */
export const adminLaunchesList = (
  query: AdminLaunchesQuery,
  now: Date,
): Effect.Effect<AdminLaunches, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const since = new Date(now.getTime() - PERIOD_MS[query.period]);
    const inPeriod = and(
      gte(sessions.createdAt, since),
      exists(
        db
          .select({ one: sql`1` })
          .from(sessionStateMarks)
          .where(
            and(
              eq(sessionStateMarks.sessionId, sessions.id),
              eq(sessionStateMarks.at, sessions.createdAt),
            ),
          ),
      ),
    );

    const gameRows = yield* db
      .selectDistinct({ appId: games.appId, name: games.name })
      .from(sessions)
      .innerJoin(games, eq(sessions.appId, games.appId))
      .where(inPeriod)
      .orderBy(asc(games.appId));

    const serverId = sql`coalesce(${installJobs.workerId}, ${sessions.workerId}, ${sessions.reservedWorkerId})`;
    const rows = yield* db
      .select({
        id: sessions.id,
        appId: sessions.appId,
        gameName: games.name,
        userName: user.name,
        createdAt: sessions.createdAt,
        failReason: sessions.failReason,
        installJobId: sessions.installJobId,
        cloudCreatedAt: cloudServers.createdAt,
        cloudReadyAt: cloudServers.readyAt,
      })
      .from(sessions)
      .innerJoin(games, eq(sessions.appId, games.appId))
      .innerJoin(user, eq(sessions.userId, user.id))
      .leftJoin(installJobs, eq(sessions.installJobId, installJobs.id))
      .leftJoin(cloudServers, eq(cloudServers.workerId, serverId))
      .where(
        and(
          inPeriod,
          storeFilter(query.store),
          query.appId === undefined
            ? undefined
            : eq(sessions.appId, query.appId),
        ),
      )
      .orderBy(desc(sessions.createdAt));

    const ids = rows.map((r) => r.id);
    const jobIds = rows.flatMap((r) =>
      r.installJobId === null ? [] : [r.installJobId],
    );
    const stateRows =
      ids.length === 0
        ? []
        : yield* db
            .select({
              key: sessionStateMarks.sessionId,
              state: sessionStateMarks.state,
              at: sessionStateMarks.at,
            })
            .from(sessionStateMarks)
            .where(inArray(sessionStateMarks.sessionId, ids))
            .orderBy(asc(sessionStateMarks.at), asc(sessionStateMarks.id));
    const stageRows =
      ids.length === 0
        ? []
        : yield* db
            .select({
              key: sessionStageMarks.sessionId,
              stage: sessionStageMarks.stage,
              at: sessionStageMarks.at,
            })
            .from(sessionStageMarks)
            .where(inArray(sessionStageMarks.sessionId, ids))
            .orderBy(asc(sessionStageMarks.at));
    const installRows =
      jobIds.length === 0
        ? []
        : yield* db
            .select({
              key: installStageMarks.jobId,
              stage: installStageMarks.stage,
              at: installStageMarks.at,
            })
            .from(installStageMarks)
            .where(inArray(installStageMarks.jobId, jobIds))
            .orderBy(asc(installStageMarks.at));

    const statesOf = groupBy(stateRows);
    const stagesOf = groupBy(stageRows);
    const installOf = groupBy(installRows);

    const launches: AdminLaunch[] = rows
      .map((r): LaunchFacts => ({
        sessionId: r.id,
        appId: r.appId,
        gameName: r.gameName,
        user: r.userName,
        createdAt: r.createdAt,
        failReason: r.failReason,
        states: statesOf.get(r.id) ?? [],
        stages: stagesOf.get(r.id) ?? [],
        installStages:
          (r.installJobId === null
            ? undefined
            : installOf.get(r.installJobId)) ?? [],
        cloud:
          r.cloudCreatedAt === null
            ? null
            : { createdAt: r.cloudCreatedAt, readyAt: r.cloudReadyAt },
      }))
      .map((f) => launchTimeline(f, now))
      .filter(
        (l) =>
          query.install === undefined ||
          l.withInstall === (query.install === "with"),
      );

    return {
      summary: summarize(launches),
      launches: launches.slice(0, LIST_LIMIT),
      games: gameRows,
    };
  }).pipe(Effect.orDie);
