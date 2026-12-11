// «В облаке» — игра установлена хотя бы на одном игровом сервере или лежит в общей
// библиотеке облачных серверов.
import {
  Db,
  gamestoreApps,
  installJobs,
  isActiveInstallJob,
  loadCloudSettings,
  profiles,
  sessions,
  sharedVersions,
} from "@cg/db";
import { type CloudStatus, isOwnAppId } from "@cg/rpc";
import { and, eq, inArray, isNull, max, ne } from "drizzle-orm";
import { Effect } from "effect";

/** `null` — размер ещё не определён. */
const installPercent = (
  bytesDownloaded: number | null,
  bytesTotal: number | null,
) =>
  bytesTotal == null
    ? null
    : Math.round(((bytesDownloaded ?? 0) / bytesTotal) * 100);

/**
 * `Missing` в карту не попадает (см. `cloudStatusOf`). Активных установок может
 * быть несколько, по одной на сервер, — процент берётся у первой попавшейся.
 * Свои игры всегда `Ready`: пакет раскатан на воркеры, а не ставится через
 * Steam; есть ли он на подходящем воркере, проверяет `gameAvailable`.
 */
export const cloudStatuses = (
  appIds: ReadonlyArray<number>,
): Effect.Effect<ReadonlyMap<number, CloudStatus>, never, Db> =>
  Effect.gen(function* () {
    const status = new Map<number, CloudStatus>();
    for (const appId of appIds)
      if (isOwnAppId(appId)) status.set(appId, { _tag: "Ready" });
    const ids = appIds.filter((appId) => !isOwnAppId(appId));
    if (ids.length === 0) return status;
    const db = yield* Db;

    const ready = yield* db
      .selectDistinct({ appId: gamestoreApps.appId })
      .from(gamestoreApps)
      .where(inArray(gamestoreApps.appId, ids));
    for (const row of ready) status.set(row.appId, { _tag: "Ready" });

    // Выключенный режим — новые серверы локальные и ставят игру себе. Удаляемую версию
    // оркестратор уже не размещает.
    if ((yield* loadCloudSettings).sharedLibrary.enabled) {
      const shared = yield* db
        .selectDistinct({ appId: sharedVersions.appId })
        .from(sharedVersions)
        .where(
          and(
            inArray(sharedVersions.appId, ids),
            isNull(sharedVersions.deletingAt),
          ),
        );
      for (const row of shared) status.set(row.appId, { _tag: "Ready" });
    }

    const active = yield* db
      .select({
        appId: installJobs.appId,
        bytesDownloaded: installJobs.bytesDownloaded,
        bytesTotal: installJobs.bytesTotal,
        stage: installJobs.stage,
      })
      .from(installJobs)
      .where(and(inArray(installJobs.appId, ids), isActiveInstallJob));
    for (const row of active)
      if (!status.has(row.appId))
        status.set(row.appId, {
          _tag: "Installing",
          // На этапе `components` байты — компонентов Steam, не игры.
          percent:
            row.stage === "components"
              ? null
              : installPercent(row.bytesDownloaded, row.bytesTotal),
        });

    return status;
  }).pipe(Effect.orDie);

export const cloudStatusOf = (
  statuses: ReadonlyMap<number, CloudStatus>,
  appId: number,
): CloudStatus => statuses.get(appId) ?? { _tag: "Missing" };

/** Облачный профиль Steam — сохранения и настройки. */
export const hasSteamProfile = (
  userId: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ userId: profiles.userId })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    return rows.length > 0;
  }).pipe(Effect.orDie);

export const lastPlayedAt = (
  userId: string,
  appIds: ReadonlyArray<number>,
): Effect.Effect<ReadonlyMap<number, string>, never, Db> =>
  Effect.gen(function* () {
    if (appIds.length === 0) return new Map();
    const db = yield* Db;
    const rows = yield* db
      .select({
        appId: sessions.appId,
        lastPlayedAt: max(sessions.createdAt),
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          inArray(sessions.appId, [...appIds]),
          ne(sessions.state, "failed"),
        ),
      )
      .groupBy(sessions.appId);

    const map = new Map<number, string>();
    for (const row of rows)
      if (row.lastPlayedAt != null)
        map.set(row.appId, row.lastPlayedAt.toISOString());
    return map;
  }).pipe(Effect.orDie);
