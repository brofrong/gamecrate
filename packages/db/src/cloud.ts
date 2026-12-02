// Общие функции БД облачных серверов Selectel (план «Автомасштабирование»):
// заводит и снимает с эксплуатации воркера облачного сервера, проверяет его
// занятость перед удалением, хранит настройки и статус облака. Настройки и
// статус читают и api (админка), и оркестратор (`CloudScaler`) — отсюда
// общий модуль здесь, а не в apps/api, как `settings.ts` для сессий, но для
// облака без дублирования между приложениями (задача 1 плана).
import {
  CloudProviderStatus,
  CloudSettings,
  cloudSettingsKey,
  cloudStatusKey,
  defaultCloudSettings,
  withCloudSettingsDefaults,
} from "@cg/rpc";
import { and, eq, inArray, isNotNull, isNull, type SQL } from "drizzle-orm";
import { DateTime, Effect, Schema } from "effect";
import { Db } from "./Db";
import {
  cloudServers,
  gamestoreApps,
  installJobs,
  LIVE_CLOUD_STATES,
  sessions,
  settings,
  workerCredentials,
  workers,
} from "./schema";
import { newEnrollCode, sha256Hex } from "./workerTokens";

/**
 * Заводит воркер облачного сервера: строка `workers` (`publicIp: ""`,
 * `slots: 0`, переданные класс и регион — реальные `publicIp`/`slots` сервер
 * сообщит сам при первом подключении, как обычный воркер, см.
 * `workerEnroll.createWorker`) и `worker_credentials` с хэшем нового
 * одноразового кода подключения, который живёт `opts.codeTtlMs` (не
 * фиксированные `ENROLL_CODE_TTL_MS` — у облачных серверов своё окно
 * ожидания подключения агента, настройка `CloudSettings.enrollTimeoutMinutes`).
 * Код виден вызывающему только тут — в БД остаётся лишь его хэш (`sha256Hex`).
 * Обе вставки — одной транзакцией.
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
 * Снимает воркера облачного сервера с эксплуатации перед удалением (спека
 * «Удаление»): отзывает токен и код подключения (`revokedAt = now` —
 * оркестратор рвёт соединение этого воркера, новый код не выпускается),
 * удаляет строки его библиотеки (`gamestore_apps` — сервер физически
 * исчезнет, установленные на нём игры эфемерны) и помечает воркера
 * `draining` (новые сессии/установки не берёт, как обычный `draining`).
 * Активные сессии/установки этого воркера не трогает — их отпустит сверка,
 * здесь только подготовка к удалению. Одной транзакцией.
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
          .update(workers)
          .set({ draining: true })
          .where(eq(workers.id, workerId));
      }),
    );
  }).pipe(Effect.orDie);

/**
 * `workerId` всех «живых» облачных серверов (`LIVE_CLOUD_STATES`) — например,
 * чтобы цикл автомасштабирования не считал уже отмеченный на удаление
 * (`deleting`) сервер свободным местом. Запись без `workerId` (только
 * запрошена, агент ещё не подключился) не входит в множество.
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

/**
 * Резерв места сессии действует (спека 2026-12-02 «Скачивание на свободный
 * сервер»): `reserved_worker_id` задан и сессия ещё в очереди или в
 * установке. То же условие — у частичного уникального индекса
 * `sessions_reserved_worker_slot_idx`. Кончилась сессия — резерв гаснет сам,
 * колонки чистить не нужно. Здесь, а не в планировщике: его же учитывают
 * `workerBusy` и цикл автомасштабирования.
 */
export const activeReservation: SQL = and(
  isNotNull(sessions.reservedWorkerId),
  inArray(sessions.state, ["queued", "installing"]),
)!;

/**
 * Воркер занят: держит слот сессии (как `holdsSlot` в
 * `apps/orchestrator/src/SessionRepo.ts` — слот взят и ещё не выпущен),
 * на нём действует резерв места (`activeReservation` — там качается игра
 * для сессии, которая запустится на нём) или он ведёт задачу установки в
 * `queued`/`running`. Используется перед удалением облачного сервера —
 * занятый не удаляется.
 */
export const workerBusy = (
  workerId: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [slotRow] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.workerId, workerId),
          isNotNull(sessions.slot),
          isNull(sessions.slotReleasedAt),
        ),
      )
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
      .where(
        and(
          eq(installJobs.workerId, workerId),
          inArray(installJobs.state, ["queued", "running"]),
        ),
      )
      .limit(1);
    return jobRow !== undefined;
  }).pipe(Effect.orDie);

const decodeCloudSettings = Schema.decodeUnknownEffect(CloudSettings);

/**
 * Настройки облака. Записи нет — значения по умолчанию; недостающие поля
 * (запись прежней версии) — дополняются значениями по умолчанию; запись не
 * проходит схему — тоже по умолчанию, с предупреждением в логе. Ошибки БД —
 * дефекты. По образцу `loadSessionSettings` (`apps/api/src/admin/settings.ts`).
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
    return yield* decodeCloudSettings(withCloudSettingsDefaults(row.value)).pipe(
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

/** Сохраняет настройки облака (значение уже проверено схемой RPC) и возвращает их. */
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

/** Статус облака, пока ни одной проверки Selectel ещё не было. */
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

/**
 * Статус облака (последняя проверка Selectel циклом автомасштабирования).
 * Записи нет или она не проходит схему — значения «проверок ещё не было»
 * (`defaultCloudStatus`), с предупреждением в логе во втором случае. Ошибки
 * БД — дефекты.
 */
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

/** Сохраняет статус облака и возвращает его. */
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
