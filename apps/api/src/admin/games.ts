// Библиотека своя у каждого сервера, поэтому строка — пара (сервер, игра).
// Api только ставит `deleting_at`; файлы удаляет агент, строку убирает
// оркестратор (`GameDeleter.ts`, событие `GameDeleted`; у общей библиотеки —
// `SharedLibrary.ts`, событие `SharedVersionDeleted`).
// У своих сборок нет размера, установки и удаления: только где раскатан пакет
// и флаг «Открыта игрокам».
import {
  Db,
  egsGames,
  games,
  gamestoreApps,
  hasNewerSharedVersion,
  hasPackage,
  installJobs,
  isActiveInstallJob,
  librarySpace,
  loadCloudSettings,
  ownGameCopies,
  ownGames,
  ownGameVersions,
  sessions,
  sharedVersionBusy,
  sharedVersions,
  workers,
} from "@cg/db";
import {
  type AdminEgsGame,
  type AdminGame,
  type AdminGames,
  type AdminOwnGame,
  type AdminSharedVersion,
  EGS_APP_ID_MAX,
  EGS_APP_ID_MIN,
} from "@cg/rpc";
import {
  type AnyColumn,
  and,
  arrayContains,
  asc,
  desc,
  eq,
  isNull,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { Effect } from "effect";
import { holdsSlot, isActive } from "../session/SessionRepo";

/** «Запуск» — сессия, дошедшая до размещения на воркере (`worker_id is not null`). */
const placedOn = (workerId: AnyColumn | undefined) =>
  workerId === undefined
    ? sql`${sessions.workerId} is not null`
    : sql`${sessions.workerId} = ${workerId}`;

const launchesSqlFor = (appId: AnyColumn, workerId?: AnyColumn) =>
  sql<number>`(select count(*)::int from ${sessions} where ${sessions.appId} = ${appId} and ${placedOn(workerId)})`;

/** Момент создания последней из сессий `launchesSqlFor` (у сессии нет отдельной метки «поставлена на воркер»). */
const lastLaunchAtSqlFor = (appId: AnyColumn, workerId?: AnyColumn) =>
  sql<Date | null>`(select max(${sessions.createdAt}) from ${sessions} where ${sessions.appId} = ${appId} and ${placedOn(workerId)})`;

/** Без `workerId` считаются и ещё не размещённые сессии (свои сборки). */
const activeSessionsSqlFor = (appId: AnyColumn, workerId?: AnyColumn) =>
  workerId === undefined
    ? sql<number>`(select count(*)::int from ${sessions} where ${sessions.appId} = ${appId} and ${isActive})`
    : sql<number>`(select count(*)::int from ${sessions} where ${sessions.appId} = ${appId} and ${sessions.workerId} = ${workerId} and ${isActive})`;

const installingSql = sql<boolean>`exists (select 1 from ${installJobs} where ${installJobs.appId} = ${gamestoreApps.appId} and ${installJobs.workerId} = ${gamestoreApps.workerId} and ${installJobs.state} in ('queued', 'running'))`;

/** Та же проверка, что в библиотеке игрока и `EpicLoginRepo`. */
const isEgsAppId = (appId: number): boolean =>
  appId >= EGS_APP_ID_MIN && appId <= EGS_APP_ID_MAX;

/**
 * Столбцы EGS `null`, если строка Steam или каталог EGS уже не знает игру.
 * Steam и EGS делятся по диапазону `appId`, а не по `appName`: иначе строка EGS
 * выпадала бы из раздела, пока каталог её временно не возвращает.
 * `buildId` — версия на этом сервере: у Steam buildid, у EGS версия сборки Legendary.
 */
const gameColumns = {
  workerId: gamestoreApps.workerId,
  appId: gamestoreApps.appId,
  name: games.name,
  sizeBytes: gamestoreApps.sizeBytes,
  installedAt: gamestoreApps.installedAt,
  deletingAt: gamestoreApps.deletingAt,
  deleteError: gamestoreApps.deleteError,
  buildId: gamestoreApps.buildId,
  launches: launchesSqlFor(gamestoreApps.appId, gamestoreApps.workerId),
  lastLaunchAt: lastLaunchAtSqlFor(gamestoreApps.appId, gamestoreApps.workerId),
  activeSessions: activeSessionsSqlFor(
    gamestoreApps.appId,
    gamestoreApps.workerId,
  ),
  installing: installingSql,
  appName: egsGames.appName,
  blockedReason: egsGames.blockedReason,
  thirdParty: egsGames.thirdParty,
  latestVersion: egsGames.buildVersion,
};

type GameRow = {
  readonly workerId: string;
  readonly appId: number;
  readonly name: string;
  readonly sizeBytes: number;
  readonly installedAt: Date;
  readonly deletingAt: Date | null;
  readonly deleteError: string | null;
  readonly buildId: string;
  readonly launches: number;
  readonly lastLaunchAt: Date | null;
  readonly activeSessions: number;
  readonly installing: boolean;
  readonly appName: string | null;
  readonly blockedReason: string | null;
  readonly thirdParty: string | null;
  readonly latestVersion: string | null;
};

const toAdminGame = (row: GameRow): AdminGame => ({
  workerId: row.workerId,
  appId: row.appId,
  name: row.name,
  sizeBytes: row.sizeBytes,
  installedAt: row.installedAt.toISOString(),
  lastLaunchAt: row.lastLaunchAt?.toISOString() ?? null,
  launches: row.launches,
  activeSessions: row.activeSessions,
  installing: row.installing,
  deleting: row.deletingAt !== null,
  deleteError: row.deleteError,
});

/** `latestVersion` — версия `Live` по каталогу EGS. */
const toAdminEgsGame = (row: GameRow): AdminEgsGame => ({
  ...toAdminGame(row),
  installedVersion: row.buildId,
  latestVersion: row.latestVersion,
  appName: row.appName,
  blockedReason: row.blockedReason,
  thirdParty: row.thirdParty,
});

/** Копии версии, которую сейчас запускают (`own_games.version`). */
const currentCopiesSql = (state: SQL) =>
  sql<number>`(select count(*)::int from ${ownGameCopies} join ${ownGameVersions} on ${ownGameVersions.id} = ${ownGameCopies.versionId} where ${ownGameVersions.appId} = ${ownGames.appId} and ${ownGameVersions.version} = ${ownGames.version} ${state})`;

const ownGameColumns = {
  appId: ownGames.appId,
  name: games.name,
  slug: ownGames.slug,
  version: ownGames.version,
  published: ownGames.published,
  launches: launchesSqlFor(ownGames.appId),
  lastLaunchAt: lastLaunchAtSqlFor(ownGames.appId),
  activeSessions: activeSessionsSqlFor(ownGames.appId),
  copiesReady: currentCopiesSql(sql`and ${ownGameCopies.state} = 'ready'`),
  copiesTotal: currentCopiesSql(sql``),
  copiesFailed: currentCopiesSql(sql`and ${ownGameCopies.state} = 'failed'`),
  uploading: sql<boolean>`exists (select 1 from ${ownGameVersions} where ${ownGameVersions.appId} = ${ownGames.appId} and ${ownGameVersions.state} = 'uploading')`,
};

type OwnGameRow = {
  readonly appId: number;
  readonly name: string;
  readonly slug: string;
  readonly version: string | null;
  readonly published: boolean;
  readonly launches: number;
  readonly lastLaunchAt: Date | null;
  readonly activeSessions: number;
  readonly copiesReady: number;
  readonly copiesTotal: number;
  readonly copiesFailed: number;
  readonly uploading: boolean;
};

const toAdminOwnGame = (
  row: OwnGameRow,
  workerIds: ReadonlyArray<string>,
): AdminOwnGame => ({
  appId: row.appId,
  name: row.name,
  slug: row.slug,
  version: row.version,
  published: row.published,
  workers: workerIds,
  launches: row.launches,
  lastLaunchAt: row.lastLaunchAt?.toISOString() ?? null,
  activeSessions: row.activeSessions,
  copiesReady: row.copiesReady,
  copiesTotal: row.copiesTotal,
  copiesFailed: row.copiesFailed,
  uploading: row.uploading,
});

/**
 * `workers` — воркеры, где раскатан именно этот пакет (точное совпадение
 * `slug`/`version`). Считается в памяти: своих игр и воркеров мало.
 */
const listOwnGames = (): Effect.Effect<
  ReadonlyArray<AdminOwnGame>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select(ownGameColumns)
      .from(ownGames)
      .innerJoin(games, eq(ownGames.appId, games.appId))
      .where(isNull(ownGames.deletingAt))
      .orderBy(asc(games.name));
    if (rows.length === 0) return [];

    const workerRows = yield* db
      .select({ id: workers.id, stats: workers.stats })
      .from(workers)
      .where(arrayContains(workers.roles, ["worker"]))
      .orderBy(asc(workers.id));

    return rows.map((row) => {
      const version = row.version;
      return toAdminOwnGame(
        row,
        version === null
          ? []
          : workerRows
              .filter((w) => hasPackage(w.stats, { slug: row.slug, version }))
              .map((w) => w.id),
      );
    });
  }).pipe(Effect.orDie);

/**
 * Запуски версии — сессии, размещённые на ней (`shared_version_id` ставит
 * оркестратор при размещении и снимает при откате).
 */
const sharedVersionColumns = {
  id: sharedVersions.id,
  appId: sharedVersions.appId,
  name: games.name,
  buildId: sharedVersions.buildId,
  sizeBytes: sharedVersions.sizeBytes,
  publishedAt: sharedVersions.publishedAt,
  deletingAt: sharedVersions.deletingAt,
  deleteError: sharedVersions.deleteError,
  launches: sql<number>`(select count(*)::int from ${sessions} where ${sessions.sharedVersionId} = ${sharedVersions.id})`,
  lastLaunchAt: sql<Date | null>`(select max(${sessions.createdAt}) from ${sessions} where ${sessions.sharedVersionId} = ${sharedVersions.id})`,
  activeSessions: sql<number>`(select count(*)::int from ${sessions} where ${sessions.sharedVersionId} = ${sharedVersions.id} and ${isActive})`,
  stale: sql<boolean>`${hasNewerSharedVersion}`.mapWith(Boolean),
};

/** Место — тот же расчёт, по которому оркестратор решает о вытеснении. */
const listShared = (
  now: Date,
): Effect.Effect<AdminGames["shared"], never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select(sharedVersionColumns)
      .from(sharedVersions)
      .innerJoin(games, eq(sharedVersions.appId, games.appId))
      .orderBy(
        asc(games.name),
        desc(sharedVersions.publishedAt),
        asc(sharedVersions.id),
      );
    const cloudSettings = yield* loadCloudSettings;
    if (!cloudSettings.sharedLibrary.enabled && rows.length === 0) return null;
    const space = yield* librarySpace(now);
    return {
      usedBytes: space.usedBytes,
      totalBytes: space.totalBytes,
      versions: rows.map((row): AdminSharedVersion => ({
        id: row.id,
        appId: row.appId,
        name: row.name,
        buildId: row.buildId,
        sizeBytes: row.sizeBytes,
        publishedAt: row.publishedAt.toISOString(),
        lastLaunchAt: row.lastLaunchAt?.toISOString() ?? null,
        launches: row.launches,
        activeSessions: row.activeSessions,
        stale: row.stale,
        deleting: row.deletingAt !== null,
        deleteError: row.deleteError,
      })),
    };
  }).pipe(Effect.orDie);

/**
 * `service` — служебные пакеты (Proton, Steam Linux Runtime и т. п.): часть
 * библиотеки первого по `id` воркера `gamestore`, которой нет в его строках
 * `gamestore_apps`. `null` — нет такого воркера или снимка его библиотеки.
 */
export const listGames = (now: Date): Effect.Effect<AdminGames, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select(gameColumns)
      .from(gamestoreApps)
      .innerJoin(games, eq(gamestoreApps.appId, games.appId))
      .leftJoin(egsGames, eq(gamestoreApps.appId, egsGames.appId))
      .orderBy(
        desc(gamestoreApps.sizeBytes),
        asc(gamestoreApps.workerId),
        asc(gamestoreApps.appId),
      );
    const own = yield* listOwnGames();
    const shared = yield* listShared(now);

    const [gamestoreWorker] = yield* db
      .select({ id: workers.id, stats: workers.stats })
      .from(workers)
      .where(arrayContains(workers.roles, ["gamestore"]))
      .orderBy(asc(workers.id))
      .limit(1);
    const library = gamestoreWorker?.stats?.library;
    const installedAppIds = new Set(
      rows
        .filter((row) => row.workerId === gamestoreWorker?.id)
        .map((row) => row.appId),
    );
    const serviceApps = library?.filter(
      (app) => !installedAppIds.has(app.appId),
    );

    return {
      games: rows.filter((row) => !isEgsAppId(row.appId)).map(toAdminGame),
      own,
      egs: rows.filter((row) => isEgsAppId(row.appId)).map(toAdminEgsGame),
      service:
        serviceApps === undefined
          ? null
          : {
              count: serviceApps.length,
              sizeBytes: serviceApps.reduce(
                (sum, app) => sum + app.sizeBytes,
                0,
              ),
              names: serviceApps.map((app) => app.name),
            },
      shared,
    };
  }).pipe(Effect.orDie);

/**
 * `reason` не `null` — игроки видят игру «недоступной» с этой причиной
 * (`library/rpc.ts`). Нет строки `egs_games` — не ошибка: игра ушла из каталога.
 */
export const setEgsBlocked = (
  appId: number,
  reason: string | null,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(egsGames)
      .set({ blockedReason: reason })
      .where(eq(egsGames.appId, appId));
  }).pipe(Effect.orDie);

/**
 * Строка `gamestore_apps` берётся `FOR UPDATE`, а `Scheduler.placeOne` читает её
 * `FOR SHARE` перед размещением (`InstallRepo.installedOn`): либо он видит
 * пометку, либо мы видим его сессию. Сессии и установки других серверов не мешают.
 * `coalesce` сохраняет время первого запроса.
 */
export const deleteGame = (
  workerId: string,
  appId: number,
  now: Date,
): Effect.Effect<"started" | "inUse" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const entry = and(
      eq(gamestoreApps.workerId, workerId),
      eq(gamestoreApps.appId, appId),
    );
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const [app] = yield* db
          .select({ id: gamestoreApps.appId })
          .from(gamestoreApps)
          .where(entry)
          .for("update");
        if (app === undefined) return "notFound" as const;

        // `holdsSlot`: строка уже терминальная, но контейнер на GPU ещё жив.
        const [activeSession] = yield* db
          .select({ id: sessions.id })
          .from(sessions)
          .where(
            and(
              eq(sessions.appId, appId),
              eq(sessions.workerId, workerId),
              or(isActive, holdsSlot),
            ),
          )
          .limit(1);
        if (activeSession !== undefined) return "inUse" as const;

        const [activeJob] = yield* db
          .select({ id: installJobs.id })
          .from(installJobs)
          .where(
            and(
              eq(installJobs.appId, appId),
              eq(installJobs.workerId, workerId),
              isActiveInstallJob,
            ),
          )
          .limit(1);
        if (activeJob !== undefined) return "inUse" as const;

        yield* db
          .update(gamestoreApps)
          .set({
            deletingAt: sql`coalesce(${gamestoreApps.deletingAt}, ${now.toISOString()}::timestamptz)`,
            // Не ждём итога агента, чтобы строка не мигала старой ошибкой.
            deleteError: null,
          })
          .where(entry);
        return "started" as const;
      }),
    );
  }).pipe(Effect.orDie);

/**
 * Строка версии берётся `FOR UPDATE`, а `Scheduler` читает свежайшую версию `FOR SHARE`
 * перед размещением (`SharedLibraryRepo.freshVersion`): либо он видит пометку, либо
 * мы — его сессию. Занятость проверяет отдельный запрос после блокировки: под
 * READ COMMITTED он видит сессии, закоммиченные до неё. `coalesce` сохраняет место
 * версии в очереди удаления оркестратора.
 */
export const deleteShared = (
  versionId: string,
  now: Date,
): Effect.Effect<"started" | "inUse" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const [version] = yield* db
          .select({ id: sharedVersions.id })
          .from(sharedVersions)
          .where(eq(sharedVersions.id, versionId))
          .for("update");
        if (version === undefined) return "notFound" as const;

        const marked = yield* db
          .update(sharedVersions)
          .set({
            deletingAt: sql`coalesce(${sharedVersions.deletingAt}, ${now.toISOString()}::timestamptz)`,
            // Не ждём итога агента, чтобы рядом с новой попыткой не висела старая ошибка.
            deleteError: null,
          })
          .where(and(eq(sharedVersions.id, versionId), not(sharedVersionBusy)))
          .returning({ id: sharedVersions.id });
        return marked.length > 0 ? ("started" as const) : ("inUse" as const);
      }),
    );
  }).pipe(Effect.orDie);

/** Удаляемую игру не открыть: её копии и пакеты уже убирают. */
export const setPublished = (
  appId: number,
  published: boolean,
): Effect.Effect<"ok" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .update(ownGames)
      .set({ published })
      .where(and(eq(ownGames.appId, appId), isNull(ownGames.deletingAt)))
      .returning({ appId: ownGames.appId });
    return rows.length > 0 ? ("ok" as const) : ("notFound" as const);
  }).pipe(Effect.orDie);
