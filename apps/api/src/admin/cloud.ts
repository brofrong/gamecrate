// RPC `admin.cloud.*`: блок «Облако Selectel» в админке (план
// «Автомасштабирование», «Админка»). Только читает и пишет БД — к Selectel
// сам не обращается (это дело оркестратора, `CloudScaler`); намерения
// админки (создать/удалить сервер сейчас) приходят оркестратору через
// строки `cloud_servers` (`requested`, `deleteRequestedAt`), настройки и
// статус — через функции `@cg/db` (Task 1).
import {
  cloudServers,
  Db,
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
  or,
  sql,
} from "drizzle-orm";
import { Effect } from "effect";
import { randomBytes } from "node:crypto";
import { isUuid } from "../dbErrors";

/** Москва — фиксированный UTC+3, без перехода на летнее время (как в `TimeRepo.ts`). */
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

/** Отрезок `[date, date]`, обрезанный границами периода `[from, to)`. */
const clamp = (date: Date, from: Date, to: Date): Date =>
  new Date(Math.min(Math.max(date.getTime(), from.getTime()), to.getTime()));

/**
 * Оценка расхода облака за сегодня и текущий месяц по Москве (блок «Облако
 * Selectel», не счёт — биллинг Selectel ролью member недоступен): по каждой
 * строке `cloud_servers` (живой и удалённой — вся история, которая могла
 * коснуться периода) берём отрезок жизни `[createdAt, deletedAt ?? now)`,
 * обрезаем его границами периода и считаем часы (`billedHours`), сумма ×
 * `pricePerHourRub`, округление до целого. Запрос ограничен строками,
 * которые вообще могли коснуться текущего месяца (а значит, и сегодня —
 * подмножество месяца) — `createdAt < monthTo` и (`deletedAt` не выставлен,
 * либо `deletedAt >= monthFrom`).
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
          or(isNull(cloudServers.deletedAt), gte(cloudServers.deletedAt, monthFrom)),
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
 * Данные блока «Облако Selectel» (`admin.cloud.get`): настройки, статус
 * (`null` — проверок Selectel ещё не было, нет записи `cloudStatus` в
 * `settings`), список серверов и оценка расхода. `busy`/`deleteRequested` —
 * по самой строке и `workerBusy` (@cg/db).
 *
 * Список серверов — «живые» (`LIVE_CLOUD_STATES`) + `deleting`/`failed` без
 * ограничения по возрасту, + `deleted` за последние 7 дней (новые сверху).
 * `deleting`/`failed` не входят в `LIVE_CLOUD_STATES` (в счёт
 * мин/макс/занятых воркеров они не идут), но это не повод прятать их из
 * админки: `CloudScaler` держит такую строку (без `deletedAt`) до тех пор,
 * пока воркер занят (`workerBusy`) — это может быть вся игровая сессия, а
 * `failed` может застрять и дольше при повторяющихся ошибках Selectel.
 * Админ, нажавший «удалить» на занятом сервере, или увидевший ошибку, не
 * должен на это время терять сервер и его `error` из вида.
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

    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const rows = yield* db
      .select()
      .from(cloudServers)
      .where(
        or(
          inArray(cloudServers.state, [
            ...LIVE_CLOUD_STATES,
            "deleting",
            "failed",
          ]),
          and(
            eq(cloudServers.state, "deleted"),
            gte(cloudServers.deletedAt, sevenDaysAgo),
          ),
        ),
      )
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
          };
        }),
    );

    const spend = yield* cloudSpend(now, cloudSettings.pricePerHourRub);

    return { settings: cloudSettings, status, servers, spend };
  }).pipe(Effect.orDie);

/**
 * Сохранить настройки автомасштабирования (`admin.cloud.update`). Класс/
 * регион заданы (не `null`), но такого класса/региона нет — `"classNotFound"`
 * / `"regionNotFound"`. Квота плавающих IP известна (`loadCloudStatus`) и
 * `maxServers` больше `floatingIpQuota − 1` — `"maxAboveQuota"` (на каждый
 * сервер уходит один плавающий IP, квота известна не всегда — тогда проверку
 * пропускаем). Остальное (минимум ≤ максимум, окно удаления, диапазоны)
 * уже проверила схема `CloudSettings` до вызова этой функции.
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
 * «Добавить сервер сейчас» (`admin.cloud.addServer`): вставить строку
 * `requested` (цикл автомасштабирования сам создаст её в Selectel, минуя
 * проверку спроса и паузы — спека «Админка»), если «живых»
 * (`LIVE_CLOUD_STATES`) меньше `maxServers`, иначе — `"atMax"`.
 * Advisory-лок на весь ход транзакции (как `SteamLoginRepo.start`) — иначе
 * при READ COMMITTED два одновременных клика могут оба пройти проверку
 * счёта до того, как второй увидит вставку первого, и вместе превысить
 * максимум. Имя сервера — `sel-<6 hex>`, как в оркестраторе
 * (`cloudRows.createServer`), образ/флейвор — снимок текущих настроек.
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
 * «Удалить сейчас» (`admin.cloud.deleteServer`): `deleteRequestedAt = now`
 * на «живой» (`LIVE_CLOUD_STATES`) строке — цикл автомасштабирования уведёт
 * её на обслуживание и удалит сам, когда она освободится (`planScale`,
 * `CloudScaler`). Повтор на той же строке — не ошибка (`"ok"` снова, метка
 * просто обновляется). Нет такой «живой» строки (не uuid, не найдена, уже
 * удаляется/удалена/в сбое) — `"notFound"`.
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
