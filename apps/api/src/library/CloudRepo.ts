// Статус облачной версии игры (установка хотя бы на одном игровом сервере), облачный
// профиль Steam (MVP-3) и время последней сессии — для `library.list`.
import {
  Db,
  gamestoreApps,
  installJobs,
  isActiveInstallJob,
  profiles,
  sessions,
} from "@cg/db";
import { type CloudStatus, isOwnAppId } from "@cg/rpc";
import { and, eq, inArray, max, ne } from "drizzle-orm";
import { Effect } from "effect";

/** Процент загрузки: неизвестен, если размер ещё не определён (`bytesTotal` null). */
const installPercent = (
  bytesDownloaded: number | null,
  bytesTotal: number | null,
) =>
  bytesTotal == null
    ? null
    : Math.round(((bytesDownloaded ?? 0) / bytesTotal) * 100);

/**
 * Статус облака для каждой из `appIds`: `Ready` — игра есть в `gamestore_apps`
 * хотя бы одного сервера (библиотека своя у каждого сервера, спека 2026-11-09
 * §5; «в облаке» — стоит где-нибудь); иначе `Installing`, если есть активная
 * (`queued`/`running`) задача установки на каком-нибудь сервере (их может быть
 * несколько — по одной на сервер, процент берётся у первой попавшейся); иначе `Missing`
 * (в карту не попадает — см. `cloudStatusOf`). Свои игры (`isOwnAppId`)
 * всегда `Ready`: их пакет не ставится через Steam, а раскатан на воркеры
 * (есть ли он на подходящем воркере — забота `gameAvailable`). Пустой список
 * Steam-игр — без запроса к БД.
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

    const active = yield* db
      .select({
        appId: installJobs.appId,
        bytesDownloaded: installJobs.bytesDownloaded,
        bytesTotal: installJobs.bytesTotal,
        stage: installJobs.stage,
      })
      .from(installJobs)
      .where(
        and(
          inArray(installJobs.appId, ids),
          isActiveInstallJob,
        ),
      );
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

/** `Missing`, если статус игры не попал в карту `cloudStatuses`. */
export const cloudStatusOf = (
  statuses: ReadonlyMap<number, CloudStatus>,
  appId: number,
): CloudStatus => statuses.get(appId) ?? { _tag: "Missing" };

/** Есть ли у пользователя облачный профиль Steam (сохранения и настройки, MVP-3). */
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

/**
 * Время последней не-failed сессии пользователя для каждой из `appIds`
 * (ISO 8601); игры без такой сессии в карту не попадают.
 */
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
