// Схемы здесь, а не в apps/api: настройки и статус облака Selectel в таблице `settings`
// читают и api (админка), и оркестратор.
import { Effect, Schema } from "effect";
import { cloudServerStates } from "./literals";

export const cloudSettingsKey = "cloud";
export const cloudStatusKey = "cloudStatus";

/** Обе границы включительно. */
const IntBetween = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

/** Экспорт NFS файлового хранилища Selectel: `10.77.0.5:/shares/share-…`. */
export const NFS_EXPORT_RE = /^\d{1,3}(\.\d{1,3}){3}:\/[\w./-]+$/;

/**
 * Общая библиотека игр облачных серверов. Режим запоминается у сервера при создании:
 * галочка на живые серверы не влияет. `sizeGb` — объём хранилища, по нему считается место,
 * пока ни один сервер не прислал замер.
 */
export const SharedLibrarySettings = Schema.Struct({
  enabled: Schema.Boolean,
  nfsExport: Schema.String,
  sizeGb: IntBetween(100, 100000),
});
export type SharedLibrarySettings = typeof SharedLibrarySettings.Type;

/**
 * - `enabled: false` — новые не создаются, существующие удаляются как при минимуме 0.
 * - Предел 11 — квота плавающих IP минус один служебный; `spareSlots` — запас мест сверх
 *   очереди.
 * - `imageId` печатает `deploy/selectel/build-image.sh`.
 * - Окно удаления — минуты часа: конец оплаченного часа, удалять раньше не выгоднее.
 * - `activeTimeoutMinutes` — ожидание ACTIVE у Selectel, дальше сервер `failed`.
 * - `enrollTimeoutMinutes` — ожидание агента после ACTIVE, он же TTL кода подключения.
 * - `pricePerHourRub` задаётся вручную: биллинг Selectel ролью member недоступен.
 * - `classId`/`regionId: null` — создание не начнётся.
 */
export const CloudSettings = Schema.Struct({
  enabled: Schema.Boolean,
  minServers: IntBetween(0, 11),
  maxServers: IntBetween(0, 11),
  spareSlots: IntBetween(0, 11),
  imageId: Schema.String,
  flavorId: Schema.String,
  volumeType: Schema.String,
  volumeGb: IntBetween(50, 2000),
  deleteWindowStartMinute: IntBetween(0, 59),
  deleteWindowEndMinute: IntBetween(0, 59),
  activeTimeoutMinutes: IntBetween(1, 30),
  enrollTimeoutMinutes: IntBetween(3, 60),
  pricePerHourRub: IntBetween(1, 10000),
  classId: Schema.NullOr(Schema.String),
  regionId: Schema.NullOr(Schema.String),
  sharedLibrary: SharedLibrarySettings,
}).check(
  Schema.makeFilter((o) => {
    const issues: Array<Schema.FilterIssue> = [];
    if (o.minServers > o.maxServers) {
      issues.push({
        path: ["minServers"],
        issue: "minServers должно быть не больше maxServers",
      });
    }
    if (o.deleteWindowStartMinute > o.deleteWindowEndMinute) {
      issues.push({
        path: ["deleteWindowStartMinute"],
        issue: "начало окна удаления должно быть не позже конца",
      });
    }
    if (
      o.sharedLibrary.enabled &&
      !NFS_EXPORT_RE.test(o.sharedLibrary.nfsExport)
    ) {
      issues.push({
        path: ["sharedLibrary", "nfsExport"],
        issue: "укажите адрес хранилища вида 10.77.0.5:/shares/share-…",
      });
    }
    return issues;
  }),
);
export type CloudSettings = typeof CloudSettings.Type;

export const defaultCloudSettings: CloudSettings = {
  enabled: false,
  minServers: 0,
  maxServers: 2,
  spareSlots: 0,
  imageId: "",
  flavorId: "3101",
  volumeType: "universal2.ru-6a",
  volumeGb: 200,
  deleteWindowStartMinute: 50,
  deleteWindowEndMinute: 58,
  activeTimeoutMinutes: 3,
  enrollTimeoutMinutes: 10,
  pricePerHourRub: 97,
  classId: null,
  regionId: null,
  sharedLibrary: { enabled: false, nfsExport: "", sizeGb: 1000 },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Запись прежней версии сохраняет поля админа, а не откатывается целиком к умолчаниям. */
export const withCloudSettingsDefaults = (value: unknown): unknown =>
  isRecord(value)
    ? {
        ...defaultCloudSettings,
        ...value,
        sharedLibrary: isRecord(value.sharedLibrary)
          ? {
              ...defaultCloudSettings.sharedLibrary,
              ...value.sharedLibrary,
            }
          : (value.sharedLibrary ?? defaultCloudSettings.sharedLibrary),
      }
    : value;

/** Ищется по имени с меткой установки, недостающее создаётся; id кэшируются в статусе. */
export const CloudInfra = Schema.Struct({
  networkId: Schema.String,
  subnetId: Schema.String,
  routerId: Schema.String,
  securityGroupId: Schema.String,
  externalNetworkId: Schema.String,
});
export type CloudInfra = typeof CloudInfra.Type;

/**
 * Последняя проверка Selectel. Не `CloudStatus`: имя занято в `library.ts` с другим смыслом.
 * - `pausedUntil` — пауза создания после ошибки: min(30 с × 2^(n−1), 10 мин), n =
 *   `createFailures`; счётчик сбрасывается, когда любой сервер становится `ready`.
 * - `tokenExpiresAt` — срок токена Keystone/панели; `floatingIpQuota: null` — не узнавали;
 *   `infra: null` — инфраструктура ещё не создана.
 * - `errorKind: null` — ошибки нет или она не от Selectel; после `auth`/`quota`/
 *   `notConfigured` облако не создаёт серверы (`cloudCanCreate`).
 */
export const CloudProviderStatus = Schema.Struct({
  checkedAt: Schema.String,
  error: Schema.NullOr(Schema.String),
  pausedUntil: Schema.NullOr(Schema.String),
  tokenExpiresAt: Schema.NullOr(Schema.String),
  floatingIpQuota: Schema.NullOr(Schema.Int),
  infra: Schema.NullOr(CloudInfra),
  createFailures: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(0)),
  ),
  errorKind: Schema.NullOr(
    Schema.Literals(["auth", "quota", "capacity", "notConfigured", "api"]),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
});
export type CloudProviderStatus = typeof CloudProviderStatus.Type;

/**
 * `requested` (Selectel ещё не вызван) → `creating` → `booting` (ACTIVE, ждём агента) →
 * `ready` → `draining` (новых не берёт) → `deleting` → `deleted` (строка для истории);
 * `failed` — с любого шага, дальше тоже удаление. Тот же список — `cloud_servers.state`.
 */
export const CloudServerState = Schema.Literals(cloudServerStates);
export type CloudServerState = typeof CloudServerState.Type;
