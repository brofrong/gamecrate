// Общая библиотека игр облачных серверов в БД: выбор версии для сессии, задачи установки в
// хранилище и их место, удаление версий и сверка строк с файлами хранилища.
import {
  Db,
  grantedCopyBytes,
  installJobs,
  isActiveInstallJob,
  pendingCopySpace,
  sharedRuntimes,
  sharedVersionBusy,
  sharedVersions,
} from "@cg/db";
import type { SharedMount } from "@cg/rpc";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  not,
  or,
  sql,
} from "drizzle-orm";
import { Effect } from "effect";

export { librarySpace } from "@cg/db";

export interface SharedVersion {
  readonly id: string;
  readonly appId: number;
  readonly buildId: string;
  readonly path: string;
  readonly prefixProton: string | null;
  readonly runtimes: ReadonlyArray<string>;
}

const isShared = eq(installJobs.library, "shared");
const isRunningShared = and(eq(installJobs.state, "running"), isShared);

/**
 * Самая новая не удаляемая версия игры под `FOR SHARE` (вызывать в транзакции): api и
 * вытеснение помечают удаление под `FOR UPDATE` и проверяют сессии версии — либо мы ждём их
 * коммита и уже не видим версию, либо они видят нашу сессию. `egsBuild` — сборка каталога EGS:
 * версия другой сборки устарела и не годится.
 */
export const freshVersion = (
  appId: number,
  egsBuild?: string | null,
): Effect.Effect<SharedVersion | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        id: sharedVersions.id,
        appId: sharedVersions.appId,
        buildId: sharedVersions.buildId,
        path: sharedVersions.path,
        prefixProton: sharedVersions.prefixProton,
        runtimes: sharedVersions.runtimes,
      })
      .from(sharedVersions)
      .where(
        and(
          eq(sharedVersions.appId, appId),
          isNull(sharedVersions.deletingAt),
          egsBuild === undefined || egsBuild === null
            ? undefined
            : or(
                eq(sharedVersions.buildId, egsBuild),
                eq(sharedVersions.egsCatalogBuild, egsBuild),
              ),
        ),
      )
      .orderBy(desc(sharedVersions.publishedAt), asc(sharedVersions.id))
      .limit(1)
      .for("share");
    return row;
  }).pipe(Effect.orDie);

/**
 * Версия игры удаляется: новую в хранилище не ставим, пока агент не убрал старую — в ту же
 * папку `games/<appId>/<buildId>` пошли бы обе.
 */
export const hasDeletingVersion = (
  appId: number,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ id: sharedVersions.id })
      .from(sharedVersions)
      .where(
        and(
          eq(sharedVersions.appId, appId),
          isNotNull(sharedVersions.deletingAt),
        ),
      )
      .limit(1);
    return row !== undefined;
  }).pipe(Effect.orDie);

/**
 * Активная задача игры в хранилище (на любом сервере) под `FOR UPDATE`, как
 * `InstallRepo.lockActiveJob`: под блокировкой видна и отмена админом.
 */
export const lockActiveSharedJob = (
  appId: number,
): Effect.Effect<
  | {
      readonly id: string;
      readonly workerId: string | null;
      readonly cancelRequestedAt: Date | null;
    }
  | undefined,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [job] = yield* db
      .select({
        id: installJobs.id,
        workerId: installJobs.workerId,
        cancelRequestedAt: installJobs.cancelRequestedAt,
      })
      .from(installJobs)
      .where(and(eq(installJobs.appId, appId), isShared, isActiveInstallJob))
      .orderBy(asc(installJobs.createdAt))
      .limit(1)
      .for("update");
    return job;
  }).pipe(Effect.orDie);

/** Слои сессии из версии (раскладка хранилища: `steamapps`, `prefix` внутри папки версии). */
export const mountOf = (version: SharedVersion): SharedMount => ({
  version: `${version.path}/steamapps`,
  ...(version.prefixProton !== null && {
    prefix: {
      path: `${version.path}/prefix`,
      protonBuild: version.prefixProton,
    },
  }),
  runtimes: version.runtimes.map((r) => `${r}/steamapps`),
});

/** Самая новая сборка каждого рантайма. */
export const latestRuntimeBuilds = (): Effect.Effect<
  ReadonlyArray<{ readonly appId: number; readonly path: string }>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .selectDistinctOn([sharedRuntimes.appId], {
        appId: sharedRuntimes.appId,
        path: sharedRuntimes.path,
      })
      .from(sharedRuntimes)
      .orderBy(
        asc(sharedRuntimes.appId),
        desc(sharedRuntimes.publishedAt),
        desc(sharedRuntimes.buildId),
      );
  }).pipe(Effect.orDie);

/**
 * Версии, у которых последнее автоматическое удаление не удалось: пока `deleteError` установлен,
 * от повторного вытеснения их пропускаем.
 */
export const failingVersionIds = (): Effect.Effect<
  ReadonlySet<string>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ id: sharedVersions.id })
      .from(sharedVersions)
      .where(isNotNull(sharedVersions.deleteError));
    return new Set(rows.map((r) => r.id));
  }).pipe(Effect.orDie);

/** Пути самой новой сборки каждого рантайма: нижние слои установки в хранилище. */
export const latestRuntimes = (): Effect.Effect<
  ReadonlyArray<string>,
  never,
  Db
> => latestRuntimeBuilds().pipe(Effect.map((rows) => rows.map((r) => r.path)));

/**
 * Агент `workerId` скачал игру задачи и просит `sizeBytes` под копию. После разрешения размер
 * не меняется: по нему уже посчитано место идущих копий. `true` — запрос записан.
 */
export const requestSpace = (
  workerId: string,
  jobId: string,
  sizeBytes: number,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(installJobs)
      .set({ sharedSpaceBytes: sizeBytes })
      .where(
        and(
          eq(installJobs.id, jobId),
          eq(installJobs.workerId, workerId),
          isRunningShared,
          isNull(installJobs.sharedGrantedAt),
        ),
      )
      .returning({ id: installJobs.id });
    return updated.length > 0;
  }).pipe(Effect.orDie);

/** Запрос места: задача установки или копия пакета «Из ящика» (`copyId`). */
export type SpaceRequest =
  | {
      readonly jobId: string;
      readonly workerId: string;
      readonly sizeBytes: number;
    }
  | {
      readonly copyId: string;
      readonly workerId: string;
      readonly sizeBytes: number;
    };

/**
 * Запросы места без разрешения, старые первыми, установки и копии в одной очереди. У
 * установки времени запроса нет — её место в очереди задаёт создание задачи.
 */
export const pendingSpace = (): Effect.Effect<
  ReadonlyArray<SpaceRequest>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({
        jobId: installJobs.id,
        workerId: installJobs.workerId,
        sizeBytes: installJobs.sharedSpaceBytes,
        createdAt: installJobs.createdAt,
      })
      .from(installJobs)
      .where(
        and(
          isRunningShared,
          isNotNull(installJobs.sharedSpaceBytes),
          isNull(installJobs.sharedGrantedAt),
        ),
      )
      .orderBy(asc(installJobs.createdAt), asc(installJobs.id));
    const jobs = rows.flatMap(({ jobId, workerId, sizeBytes, createdAt }) =>
      workerId === null || sizeBytes === null
        ? []
        : [{ at: createdAt, request: { jobId, workerId, sizeBytes } }],
    );
    const copies = (yield* pendingCopySpace()).map(
      ({ copyId, workerId, sizeBytes, requestedAt }) => ({
        at: requestedAt,
        request: { copyId, workerId, sizeBytes },
      }),
    );
    // Сортировка устойчивая: равные по времени остаются в порядке своих запросов.
    return [...jobs, ...copies]
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map((entry) => entry.request);
  }).pipe(Effect.orDie);

/** Идущие задачи с разрешённым копированием (все или одного агента). */
export const grantedRunning = (
  workerId?: string,
): Effect.Effect<
  ReadonlyArray<{ readonly jobId: string; readonly workerId: string }>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ jobId: installJobs.id, workerId: installJobs.workerId })
      .from(installJobs)
      .where(
        and(
          isRunningShared,
          isNotNull(installJobs.sharedGrantedAt),
          workerId === undefined
            ? undefined
            : eq(installJobs.workerId, workerId),
        ),
      )
      .orderBy(asc(installJobs.createdAt), asc(installJobs.id));
    return rows.flatMap(({ jobId, workerId }) =>
      workerId === null ? [] : [{ jobId, workerId }],
    );
  }).pipe(Effect.orDie);

/**
 * Место, обещанное идущим копиям установок и пакетов: их ещё нет в замере свободного места.
 * Итог снимает копию из суммы, а готовая уже учтена в замере или в оценке `librarySpace`.
 */
export const inFlightBytes = (): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        bytes:
          sql<number>`coalesce(sum(${installJobs.sharedSpaceBytes}), 0)`.mapWith(
            Number,
          ),
      })
      .from(installJobs)
      .where(and(isRunningShared, isNotNull(installJobs.sharedGrantedAt)));
    return (row?.bytes ?? 0) + (yield* grantedCopyBytes());
  }).pipe(Effect.orDie);

/** Разрешить копирование задаче, ждущей места. `true` — разрешение записано сейчас. */
export const grant = (
  jobId: string,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(installJobs)
      .set({ sharedGrantedAt: now })
      .where(
        and(
          eq(installJobs.id, jobId),
          isRunningShared,
          isNotNull(installJobs.sharedSpaceBytes),
          isNull(installJobs.sharedGrantedAt),
        ),
      )
      .returning({ id: installJobs.id });
    return updated.length > 0;
  }).pipe(Effect.orDie);

/** Число идущих задач хранилища: пока они есть, сверка убрала бы их подготовку. */
export const runningSharedJobs = (): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(installJobs)
      .where(isRunningShared);
    return row?.count ?? 0;
  }).pipe(Effect.orDie);

/** Версии, помеченные к удалению, в порядке пометки. */
export const deletingVersions = (): Effect.Effect<
  ReadonlyArray<{
    readonly id: string;
    readonly appId: number;
    readonly buildId: string;
    readonly path: string;
  }>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        id: sharedVersions.id,
        appId: sharedVersions.appId,
        buildId: sharedVersions.buildId,
        path: sharedVersions.path,
      })
      .from(sharedVersions)
      .where(isNotNull(sharedVersions.deletingAt))
      .orderBy(asc(sharedVersions.deletingAt), asc(sharedVersions.id));
  }).pipe(Effect.orDie);

/**
 * Пометить версии к удалению; результат — id реально помеченных, в порядке `ids`. Сначала
 * `FOR UPDATE` на строки: он ждёт планировщик, держащий версию `FOR SHARE`, и занятость
 * проверяет уже следующий запрос — с новым снимком, где сессия планировщика видна.
 */
export const markDeleting = (
  ids: ReadonlyArray<string>,
  now: Date,
): Effect.Effect<ReadonlyArray<string>, never, Db> =>
  Effect.gen(function* () {
    if (ids.length === 0) return [];
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        yield* db
          .select({ id: sharedVersions.id })
          .from(sharedVersions)
          .where(inArray(sharedVersions.id, [...ids]))
          .orderBy(asc(sharedVersions.id))
          .for("update");
        const marked = yield* db
          .update(sharedVersions)
          .set({ deletingAt: now, deleteError: null })
          .where(
            and(
              inArray(sharedVersions.id, [...ids]),
              isNull(sharedVersions.deletingAt),
              not(sharedVersionBusy),
            ),
          )
          .returning({ id: sharedVersions.id });
        const markedIds = new Set(marked.map((r) => r.id));
        return ids.filter((id) => markedIds.has(id));
      }),
    );
  }).pipe(Effect.orDie);

/**
 * Агент удалил папку версии: строка уходит, но только помеченная — повторный итог после
 * переподключения не тронет версию, с которой пометку уже сняли. `true` — строку удалили.
 */
export const removeVersion = (id: string): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const deleted = yield* db
      .delete(sharedVersions)
      .where(
        and(eq(sharedVersions.id, id), isNotNull(sharedVersions.deletingAt)),
      )
      .returning({ id: sharedVersions.id });
    return deleted.length > 0;
  }).pipe(Effect.orDie);

/**
 * Удаление не удалось: версия снова запускается, причину увидит админ. Только удаляемая —
 * поздний отказ после снятой пометки ошибку не пишет.
 */
export const clearDeleting = (
  id: string,
  reason: string,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(sharedVersions)
      .set({ deletingAt: null, deleteError: reason })
      .where(
        and(eq(sharedVersions.id, id), isNotNull(sharedVersions.deletingAt)),
      );
  }).pipe(Effect.orDie);

/**
 * Что сверка оставляет в хранилище: все версии (и удаляемые — их убирает своя команда) и
 * рантаймы; `staging` — id идущих задач хранилища.
 */
export const knownPaths = (): Effect.Effect<
  {
    readonly versions: ReadonlyArray<string>;
    readonly runtimes: ReadonlyArray<string>;
    readonly staging: ReadonlyArray<string>;
  },
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const versions = yield* db
      .select({ path: sharedVersions.path })
      .from(sharedVersions)
      .orderBy(asc(sharedVersions.path));
    const runtimes = yield* db
      .select({ path: sharedRuntimes.path })
      .from(sharedRuntimes)
      .orderBy(asc(sharedRuntimes.path));
    const staging = yield* db
      .select({ id: installJobs.id })
      .from(installJobs)
      .where(isRunningShared)
      .orderBy(asc(installJobs.id));
    return {
      versions: versions.map((r) => r.path),
      runtimes: runtimes.map((r) => r.path),
      staging: staging.map((r) => r.id),
    };
  }).pipe(Effect.orDie);

/** Файлов этих путей в хранилище нет: строки версий и рантаймов уходят. Результат — число строк. */
export const dropMissing = (
  paths: ReadonlyArray<string>,
): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    if (paths.length === 0) return 0;
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const versions = yield* db
          .delete(sharedVersions)
          .where(inArray(sharedVersions.path, [...paths]))
          .returning({ id: sharedVersions.id });
        const runtimes = yield* db
          .delete(sharedRuntimes)
          .where(inArray(sharedRuntimes.path, [...paths]))
          .returning({ path: sharedRuntimes.path });
        return versions.length + runtimes.length;
      }),
    );
  }).pipe(Effect.orDie);
