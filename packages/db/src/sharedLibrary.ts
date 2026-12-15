// Общие запросы общей библиотеки игр: занятость версий и порядок вытеснения читают
// и оркестратор (освобождение места), и api (удаление версии админом).
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  max,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Effect } from "effect";
import { loadCloudSettings, sharedCloudWorkerIds } from "./cloud";
import { holdsSlot, isActive } from "./conditions";
import { Db } from "./Db";
import {
  ownGameCopies,
  SHARED_PLACE,
  sessions,
  sharedRuntimes,
  sharedVersions,
  workers,
} from "./schema";

const newerVersion = alias(sharedVersions, "newer_version");

/**
 * Версия устарела: есть не удаляемая версия той же игры, опубликованная позже. Объект
 * общий, а `mapWith` меняет сам SQL — перед ним оборачивать в новый `sql`.
 */
export const hasNewerSharedVersion: SQL = sql`exists (select 1 from ${sharedVersions} as ${newerVersion} where ${newerVersion.appId} = ${sharedVersions.appId} and ${newerVersion.deletingAt} is null and ${newerVersion.publishedAt} > ${sharedVersions.publishedAt})`;

/**
 * Версию нельзя удалять: на ней идёт или ещё не выгружена сессия, либо это свежайшая
 * версия игры, которую ждёт сессия в `queued`/`installing` (её запустят с этой версии).
 */
export const sharedVersionBusy: SQL = or(
  sql`exists (select 1 from ${sessions} where ${sessions.sharedVersionId} = ${sharedVersions.id} and (${or(isActive, holdsSlot)}))`,
  and(
    isNull(sharedVersions.deletingAt),
    not(hasNewerSharedVersion),
    sql`exists (select 1 from ${sessions} where ${sessions.appId} = ${sharedVersions.appId} and ${inArray(sessions.state, ["queued", "installing"])})`,
  ),
)!;

export type EvictionCandidate = {
  readonly id: string;
  readonly appId: number;
  readonly buildId: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly lastLaunchAt: Date | null;
  readonly publishedAt: Date;
  readonly stale: boolean;
};

/**
 * Версии, которые можно вытеснить, в порядке удаления: сначала устаревшие (есть новее),
 * затем давно не запускавшиеся; без запусков — по времени публикации.
 */
export const evictionCandidates = (): Effect.Effect<
  ReadonlyArray<EvictionCandidate>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const lastLaunchAt = max(sessions.createdAt);
    const stale = sql<boolean>`${hasNewerSharedVersion}`.mapWith(Boolean);
    return yield* db
      .select({
        id: sharedVersions.id,
        appId: sharedVersions.appId,
        buildId: sharedVersions.buildId,
        path: sharedVersions.path,
        sizeBytes: sharedVersions.sizeBytes,
        lastLaunchAt,
        publishedAt: sharedVersions.publishedAt,
        stale,
      })
      .from(sharedVersions)
      .leftJoin(sessions, eq(sessions.sharedVersionId, sharedVersions.id))
      .where(and(isNull(sharedVersions.deletingAt), not(sharedVersionBusy)))
      .groupBy(sharedVersions.id)
      .orderBy(
        desc(stale),
        asc(sql`coalesce(${lastLaunchAt}, ${sharedVersions.publishedAt})`),
        asc(sharedVersions.id),
      );
  }).pipe(Effect.orDie);

/** Снимок старше этого не годится: сервер мог уйти, а место — измениться. */
const FRESH_STATS_MS = 2 * 60 * 1000;

export type LibrarySpace = {
  readonly freeBytes: number;
  readonly totalBytes: number;
  readonly usedBytes: number;
  readonly measured: boolean;
};

/**
 * Место в хранилище по свежему замеру сервера общего режима. Без замера — оценка:
 * размер из настроек минус всё опубликованное (удаляемые версии и копии ещё занимают место).
 */
export const librarySpace = (
  now: Date,
): Effect.Effect<LibrarySpace, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const ids = yield* sharedCloudWorkerIds();
    if (ids.size > 0) {
      const rows = yield* db
        .select({ stats: workers.stats })
        .from(workers)
        .where(
          and(
            inArray(workers.id, [...ids]),
            gte(workers.statsAt, new Date(now.getTime() - FRESH_STATS_MS)),
          ),
        )
        .orderBy(desc(workers.statsAt));
      for (const row of rows) {
        const fs = row.stats?.filesystems.find((f) =>
          f.purposes.includes("sharedLibrary"),
        );
        if (fs !== undefined) {
          return {
            totalBytes: fs.totalBytes,
            freeBytes: fs.freeBytes,
            usedBytes: fs.totalBytes - fs.freeBytes,
            measured: true,
          };
        }
      }
    }
    const settings = yield* loadCloudSettings;
    const totalBytes = settings.sharedLibrary.sizeGb * 1024 ** 3;
    const [versions] = yield* db
      .select({
        bytes:
          sql<number>`coalesce(sum(${sharedVersions.sizeBytes}), 0)`.mapWith(
            Number,
          ),
      })
      .from(sharedVersions);
    const [runtimes] = yield* db
      .select({
        bytes:
          sql<number>`coalesce(sum(${sharedRuntimes.sizeBytes}), 0)`.mapWith(
            Number,
          ),
      })
      .from(sharedRuntimes);
    const [copies] = yield* db
      .select({
        bytes:
          sql<number>`coalesce(sum(${ownGameCopies.spaceBytes}), 0)`.mapWith(
            Number,
          ),
      })
      .from(ownGameCopies)
      .where(
        and(
          eq(ownGameCopies.place, SHARED_PLACE),
          inArray(ownGameCopies.state, ["ready", "removing"]),
        ),
      );
    const usedBytes =
      (versions?.bytes ?? 0) + (runtimes?.bytes ?? 0) + (copies?.bytes ?? 0);
    return {
      totalBytes,
      usedBytes,
      freeBytes: totalBytes - usedBytes,
      measured: false,
    };
  }).pipe(Effect.orDie);
