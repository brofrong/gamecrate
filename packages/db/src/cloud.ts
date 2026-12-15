// БД облачных серверов Selectel. Здесь, а не в apps/api: настройки и статус
// облака читают и api, и оркестратор (`CloudScaler`).
import {
  CloudProviderStatus,
  CloudSettings,
  cloudSettingsKey,
  cloudStatusKey,
  defaultCloudSettings,
  withCloudSettingsDefaults,
} from "@cg/rpc";
import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { DateTime, Effect, Schema } from "effect";
import { Db } from "./Db";
import {
  cloudServers,
  gamestoreApps,
  installJobs,
  LIVE_CLOUD_STATES,
  ownGameCopies,
  sessions,
  settings,
  workerCredentials,
  workers,
} from "./schema";
import { newEnrollCode, sha256Hex } from "./workerTokens";
import { holdsSlot, isActiveInstallJob } from "./conditions";

/**
 * Возвращает одноразовый код подключения (в БД — только хэш). `publicIp`/`slots`
 * сервер сообщит сам при подключении. Срок кода — `opts.codeTtlMs`, а не
 * `ENROLL_CODE_TTL_MS`: у облака своё окно ожидания агента.
 */
export const enrollCloudWorker = (
  workerId: string,
  opts: {
    readonly classId: string;
    readonly regionId: string;
    readonly codeTtlMs: number;
  },
): Effect.Effect<string, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const now = yield* DateTime.nowAsDate;
    const code = newEnrollCode();
    const enrollCodeHash = sha256Hex(code);
    const enrollExpiresAt = new Date(now.getTime() + opts.codeTtlMs);
    yield* db.transaction(() =>
      Effect.gen(function* () {
        yield* db.insert(workers).values({
          id: workerId,
          publicIp: "",
          slots: 0,
          classId: opts.classId,
          regionId: opts.regionId,
        });
        yield* db
          .insert(workerCredentials)
          .values({ workerId, enrollCodeHash, enrollExpiresAt });
      }),
    );
    return code;
  }).pipe(Effect.orDie);

/**
 * Подготовка облачного воркера к удалению: отзыв токена, библиотека удаляется
 * (игры исчезнут вместе с диском), `draining`. Активные сессии и установки не
 * трогает — их отпустит сверка.
 */
export const retireWorker = (
  workerId: string,
  now: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.transaction(() =>
      Effect.gen(function* () {
        yield* db
          .update(workerCredentials)
          .set({ tokenHash: null, enrollCodeHash: null, revokedAt: now })
          .where(eq(workerCredentials.workerId, workerId));
        yield* db
          .delete(gamestoreApps)
          .where(eq(gamestoreApps.workerId, workerId));
        yield* db
          .delete(ownGameCopies)
          .where(eq(ownGameCopies.place, workerId));
        yield* db
          .update(workers)
          .set({ draining: true })
          .where(eq(workers.id, workerId));
      }),
    );
  }).pipe(Effect.orDie);

/**
 * `workerId` живых облачных серверов (`LIVE_CLOUD_STATES`) — чтобы автомасштабирование не
 * считало сервер в `deleting` свободным местом. Записи без `workerId` не входят.
 */
export const cloudWorkerIds = (): Effect.Effect<
  ReadonlySet<string>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ workerId: cloudServers.workerId })
      .from(cloudServers)
      .where(
        and(
          inArray(cloudServers.state, [...LIVE_CLOUD_STATES]),
          isNotNull(cloudServers.workerId),
        ),
      );
    return new Set(rows.map((row) => row.workerId as string));
  }).pipe(Effect.orDie);

/** `workerId` живых облачных серверов, созданных в режиме общей библиотеки. */
export const sharedCloudWorkerIds = (): Effect.Effect<
  ReadonlySet<string>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ workerId: cloudServers.workerId })
      .from(cloudServers)
      .where(
        and(
          inArray(cloudServers.state, [...LIVE_CLOUD_STATES]),
          isNotNull(cloudServers.workerId),
          eq(cloudServers.sharedLibrary, true),
        ),
      );
    return new Set(rows.map((row) => row.workerId as string));
  }).pipe(Effect.orDie);

/**
 * `workerId` облачных серверов, которых уже нет в Selectel: все строки с этим воркером в
 * `deleted`. Строка в любом другом состоянии (живом, `deleting`, `failed`) воркер оставляет.
 */
export const archivedCloudWorkerIds = (): Effect.Effect<
  ReadonlySet<string>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ workerId: cloudServers.workerId })
      .from(cloudServers)
      .where(isNotNull(cloudServers.workerId))
      .groupBy(cloudServers.workerId)
      .having(sql`bool_and(${cloudServers.state} = 'deleted')`);
    return new Set(rows.map((row) => row.workerId as string));
  }).pipe(Effect.orDie);

/**
 * Обязано совпадать с условием индекса `sessions_reserved_worker_slot_idx`.
 * Кончилась сессия — резерв гаснет сам, колонки чистить не нужно.
 */
export const activeReservation: SQL = and(
  isNotNull(sessions.reservedWorkerId),
  inArray(sessions.state, ["queued", "installing"]),
)!;

/** Слот, резерв или активная установка; занятый облачный сервер не удаляется. */
export const workerBusy = (
  workerId: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [slotRow] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.workerId, workerId), holdsSlot))
      .limit(1);
    if (slotRow !== undefined) return true;
    const [reservedRow] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.reservedWorkerId, workerId), activeReservation))
      .limit(1);
    if (reservedRow !== undefined) return true;
    const [jobRow] = yield* db
      .select({ id: installJobs.id })
      .from(installJobs)
      .where(and(eq(installJobs.workerId, workerId), isActiveInstallJob))
      .limit(1);
    return jobRow !== undefined;
  }).pipe(Effect.orDie);

const decodeCloudSettings = Schema.decodeUnknownEffect(CloudSettings);

/**
 * Записи нет или она не проходит схему — значения по умолчанию; недостающие поля
 * старой записи дополняются ими же.
 */
export const loadCloudSettings: Effect.Effect<CloudSettings, never, Db> =
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, cloudSettingsKey))
      .pipe(Effect.orDie);
    if (row === undefined) return defaultCloudSettings;
    return yield* decodeCloudSettings(
      withCloudSettingsDefaults(row.value),
    ).pipe(
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning(
            "Stored cloud settings are invalid, using defaults",
            String(error),
          ),
          defaultCloudSettings,
        ),
      ),
    );
  });

/** Значение уже проверено схемой RPC. */
export const saveCloudSettings = (
  value: CloudSettings,
): Effect.Effect<CloudSettings, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    // Ровно поля схемы: лишние ключи payload в БД не попадают.
    const stored: CloudSettings = {
      enabled: value.enabled,
      minServers: value.minServers,
      maxServers: value.maxServers,
      spareSlots: value.spareSlots,
      imageId: value.imageId,
      flavorId: value.flavorId,
      volumeType: value.volumeType,
      volumeGb: value.volumeGb,
      deleteWindowStartMinute: value.deleteWindowStartMinute,
      deleteWindowEndMinute: value.deleteWindowEndMinute,
      activeTimeoutMinutes: value.activeTimeoutMinutes,
      enrollTimeoutMinutes: value.enrollTimeoutMinutes,
      pricePerHourRub: value.pricePerHourRub,
      classId: value.classId,
      regionId: value.regionId,
      sharedLibrary: {
        enabled: value.sharedLibrary.enabled,
        nfsExport: value.sharedLibrary.nfsExport,
        sizeGb: value.sharedLibrary.sizeGb,
      },
    };
    yield* db
      .insert(settings)
      .values({ key: cloudSettingsKey, value: stored })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: stored, updatedAt: new Date() },
      })
      .pipe(Effect.orDie);
    return stored;
  });

const defaultCloudStatus: CloudProviderStatus = {
  checkedAt: new Date(0).toISOString(),
  error: null,
  pausedUntil: null,
  tokenExpiresAt: null,
  floatingIpQuota: null,
  infra: null,
  createFailures: 0,
  errorKind: null,
};

const decodeCloudStatus = Schema.decodeUnknownEffect(CloudProviderStatus);

/** Записи нет или она не проходит схему — «проверок ещё не было». */
export const loadCloudStatus: Effect.Effect<CloudProviderStatus, never, Db> =
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, cloudStatusKey))
      .pipe(Effect.orDie);
    if (row === undefined) return defaultCloudStatus;
    return yield* decodeCloudStatus(row.value).pipe(
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning(
            "Stored cloud status is invalid, using defaults",
            String(error),
          ),
          defaultCloudStatus,
        ),
      ),
    );
  });

export const saveCloudStatus = (
  value: CloudProviderStatus,
): Effect.Effect<CloudProviderStatus, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(settings)
      .values({ key: cloudStatusKey, value })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value, updatedAt: new Date() },
      })
      .pipe(Effect.orDie);
    return value;
  });
