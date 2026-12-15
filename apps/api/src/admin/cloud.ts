// Api к Selectel не обращается: это дело оркестратора (`CloudScaler`).
// Намерения админки передаются строками `cloud_servers` (`requested`,
// `deleteRequestedAt`), настройки и статус — через `@cg/db`.
import {
  cloudServers,
  Db,
  librarySpace,
  LIVE_CLOUD_STATES,
  loadCloudSettings,
  loadCloudStatus,
  regions,
  saveCloudSettings,
  settings,
  workerBusy,
  workerClasses,
} from "@cg/db";
import {
  type AdminCloudArchiveServer,
  type AdminCloudServer,
  type AdminCloudView,
  billedHours,
  type CloudSettings,
  cloudStatusKey,
} from "@cg/rpc";
import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { Effect } from "effect";
import { randomBytes } from "node:crypto";
import { isUuid } from "../dbErrors";

/** Москва — фиксированный UTC+3, без перехода на летнее время. */
const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Границы суток `now` в `Europe/Moscow`, как UTC-моменты (`[from, to)`). */
const dayRangeMoscow = (now: Date): { from: Date; to: Date } => {
  const moscow = new Date(now.getTime() + MOSCOW_OFFSET_MS);
  const y = moscow.getUTCFullYear();
  const m = moscow.getUTCMonth();
  const d = moscow.getUTCDate();
  return {
    from: new Date(Date.UTC(y, m, d) - MOSCOW_OFFSET_MS),
    to: new Date(Date.UTC(y, m, d + 1) - MOSCOW_OFFSET_MS),
  };
};

/** Границы текущего месяца `now` в `Europe/Moscow`, как UTC-моменты (`[from, to)`). */
const monthRangeMoscow = (now: Date): { from: Date; to: Date } => {
  const moscow = new Date(now.getTime() + MOSCOW_OFFSET_MS);
  const y = moscow.getUTCFullYear();
  const m = moscow.getUTCMonth();
  return {
    from: new Date(Date.UTC(y, m, 1) - MOSCOW_OFFSET_MS),
    to: new Date(Date.UTC(y, m + 1, 1) - MOSCOW_OFFSET_MS),
  };
};

const clamp = (date: Date, from: Date, to: Date): Date =>
  new Date(Math.min(Math.max(date.getTime(), from.getTime()), to.getTime()));

/**
 * Оценка по времени жизни серверов, а не счёт: биллинг Selectel ролью member
 * недоступен. Удалённые строки тоже считаются.
 */
const cloudSpend = (
  now: Date,
  pricePerHourRub: number,
): Effect.Effect<{ todayRub: number; monthRub: number }, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const { from: dayFrom, to: dayTo } = dayRangeMoscow(now);
    const { from: monthFrom, to: monthTo } = monthRangeMoscow(now);

    const rows = yield* db
      .select({
        createdAt: cloudServers.createdAt,
        deletedAt: cloudServers.deletedAt,
      })
      .from(cloudServers)
      .where(
        and(
          lt(cloudServers.createdAt, monthTo),
          or(
            isNull(cloudServers.deletedAt),
            gte(cloudServers.deletedAt, monthFrom),
          ),
        ),
      );

    let todayHours = 0;
    let monthHours = 0;
    for (const row of rows) {
      const end = row.deletedAt ?? now;
      todayHours += billedHours(
        clamp(row.createdAt, dayFrom, dayTo),
        clamp(end, dayFrom, dayTo),
      );
      monthHours += billedHours(
        clamp(row.createdAt, monthFrom, monthTo),
        clamp(end, monthFrom, monthTo),
      );
    }
    return {
      todayRub: Math.round(todayHours * pricePerHourRub),
      monthRub: Math.round(monthHours * pricePerHourRub),
    };
  }).pipe(Effect.orDie);

/**
 * `status` `null` — проверок Selectel ещё не было (нет записи `cloudStatus`).
 * Удалённые в список не входят (только их число, сам список — `adminCloudArchive`).
 * `deleting`/`failed` не в `LIVE_CLOUD_STATES`, но показываются без ограничения
 * по возрасту: `CloudScaler` держит такую строку, пока воркер занят (вся сессия),
 * а `failed` при повторяющихся ошибках Selectel — и дольше.
 */
export const adminCloudGet = (
  now: Date,
): Effect.Effect<AdminCloudView, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const cloudSettings = yield* loadCloudSettings;

    const [statusRow] = yield* db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, cloudStatusKey));
    const status = statusRow === undefined ? null : yield* loadCloudStatus;

    const rows = yield* db
      .select()
      .from(cloudServers)
      .where(ne(cloudServers.state, "deleted"))
      .orderBy(desc(cloudServers.createdAt));

    const servers: Array<AdminCloudServer> = yield* Effect.forEach(
      rows,
      (row) =>
        Effect.gen(function* () {
          const busy =
            row.workerId === null ? false : yield* workerBusy(row.workerId);
          return {
            id: row.id,
            name: row.name,
            workerId: row.workerId,
            state: row.state,
            publicIp: row.publicIp,
            createdAt: row.createdAt.toISOString(),
            readyAt: row.readyAt?.toISOString() ?? null,
            deletedAt: row.deletedAt?.toISOString() ?? null,
            error: row.error,
            busy,
            deleteRequested: row.deleteRequestedAt !== null,
            sharedLibrary: row.sharedLibrary,
          };
        }),
    );

    const spend = yield* cloudSpend(now, cloudSettings.pricePerHourRub);

    const [archived] = yield* db
      .select({ n: count() })
      .from(cloudServers)
      .where(eq(cloudServers.state, "deleted"));

    const sharedSpace = cloudSettings.sharedLibrary.enabled
      ? yield* librarySpace(now)
      : null;

    return {
      settings: cloudSettings,
      status,
      servers,
      spend,
      archivedCount: archived?.n ?? 0,
      sharedSpace,
    };
  }).pipe(Effect.orDie);

const ARCHIVE_LIMIT = 100;

/**
 * `deletedAt` оркестратор ставит вместе с `deleted`; строка без него (сбой данных)
 * уходит в конец и показывает время создания.
 */
export const adminCloudArchive = (): Effect.Effect<
  Array<AdminCloudArchiveServer>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({
        id: cloudServers.id,
        name: cloudServers.name,
        workerId: cloudServers.workerId,
        createdAt: cloudServers.createdAt,
        readyAt: cloudServers.readyAt,
        deletedAt: cloudServers.deletedAt,
        error: cloudServers.error,
      })
      .from(cloudServers)
      .where(eq(cloudServers.state, "deleted"))
      .orderBy(
        sql`${cloudServers.deletedAt} desc nulls last`,
        desc(cloudServers.createdAt),
      )
      .limit(ARCHIVE_LIMIT);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      workerId: row.workerId,
      createdAt: row.createdAt.toISOString(),
      readyAt: row.readyAt?.toISOString() ?? null,
      deletedAt: (row.deletedAt ?? row.createdAt).toISOString(),
      error: row.error,
    }));
  }).pipe(Effect.orDie);

/**
 * Каждый сервер занимает один плавающий IP, отсюда предел `floatingIpQuota − 1`;
 * квота известна не всегда, тогда проверка пропускается. Минимум/максимум и
 * диапазоны уже проверила схема `CloudSettings`.
 */
export const updateCloudSettings = (
  value: CloudSettings,
): Effect.Effect<
  CloudSettings | "classNotFound" | "regionNotFound" | "maxAboveQuota",
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;

    if (value.classId !== null) {
      if (!isUuid(value.classId)) return "classNotFound" as const;
      const [cls] = yield* db
        .select({ id: workerClasses.id })
        .from(workerClasses)
        .where(eq(workerClasses.id, value.classId));
      if (cls === undefined) return "classNotFound" as const;
    }

    if (value.regionId !== null) {
      if (!isUuid(value.regionId)) return "regionNotFound" as const;
      const [region] = yield* db
        .select({ id: regions.id })
        .from(regions)
        .where(eq(regions.id, value.regionId));
      if (region === undefined) return "regionNotFound" as const;
    }

    const status = yield* loadCloudStatus;
    // OpenStack отдаёт -1, когда квоты нет, — тогда максимум не ограничен.
    if (
      status.floatingIpQuota !== null &&
      status.floatingIpQuota >= 0 &&
      value.maxServers > status.floatingIpQuota - 1
    ) {
      return "maxAboveQuota" as const;
    }

    return yield* saveCloudSettings(value);
  }).pipe(Effect.orDie);

/**
 * Строку `requested` оркестратор создаёт в Selectel, минуя проверку спроса и паузы.
 * Advisory-лок: иначе под READ COMMITTED два клика оба пройдут проверку счёта
 * и превысят максимум. Имя `sel-<6 hex>` — как в оркестраторе (`cloudRows.createServer`).
 */
export const addCloudServer = (): Effect.Effect<"ok" | "atMax", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction((tx) =>
      Effect.gen(function* () {
        yield* tx.execute(
          sql`select pg_advisory_xact_lock(hashtext('admin_cloud_add_server')::bigint)`,
        );
        const cloudSettings = yield* loadCloudSettings;
        const [row] = yield* tx
          .select({ n: count() })
          .from(cloudServers)
          .where(inArray(cloudServers.state, [...LIVE_CLOUD_STATES]));
        const live = row?.n ?? 0;
        if (live >= cloudSettings.maxServers) return "atMax" as const;
        yield* tx.insert(cloudServers).values({
          name: `sel-${randomBytes(3).toString("hex")}`,
          state: "requested",
          imageId: cloudSettings.imageId,
          flavorId: cloudSettings.flavorId,
        });
        return "ok" as const;
      }),
    );
  }).pipe(Effect.orDie);

/**
 * Оркестратор уводит сервер на обслуживание и удаляет, когда тот освободится
 * (`planScale`). Повтор не ошибка: метка просто обновляется.
 */
export const deleteCloudServer = (
  id: string,
  now: Date,
): Effect.Effect<"ok" | "notFound", never, Db> =>
  Effect.gen(function* () {
    if (!isUuid(id)) return "notFound" as const;
    const db = yield* Db;
    const updated = yield* db
      .update(cloudServers)
      .set({ deleteRequestedAt: now })
      .where(
        and(
          eq(cloudServers.id, id),
          inArray(cloudServers.state, [...LIVE_CLOUD_STATES]),
        ),
      )
      .returning({ id: cloudServers.id });
    return updated.length > 0 ? ("ok" as const) : ("notFound" as const);
  }).pipe(Effect.orDie);
