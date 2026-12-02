// Настройки и статус облака Selectel (план «Автомасштабирование», решение
// владельца — облако Selectel, цикл `CloudScaler`): хранятся в таблице
// `settings` (`@cg/db`) под ключами `cloudSettingsKey`/`cloudStatusKey`, как
// `SessionSettings`/`sessionSettingsKey` в `settings.ts` — читает и api
// (админка), и оркестратор, отсюда общие схемы в `@cg/rpc`, а функции
// чтения/записи — в `@cg/db` (`loadCloudSettings` и т. д.), а не в apps/api.
import { Effect, Schema } from "effect";

/** Ключ настроек облака в таблице `settings`. */
export const cloudSettingsKey = "cloud";
/** Ключ статуса облака (последняя проверка Selectel) в таблице `settings`. */
export const cloudStatusKey = "cloudStatus";

/** Целое в диапазоне, инклюзивно с обеих сторон (как в `tariffs.ts`/`admin.ts`). */
const IntBetween = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

/**
 * Настройки автомасштабирования облака Selectel (админка, вкладка «Серверы»,
 * блок «Облако Selectel»):
 * - `enabled` — автомасштабирование включено; выключено — создание новых
 *   серверов останавливается, существующие облачные удаляются по тем же
 *   правилам, как если бы минимум был 0.
 * - `minServers`/`maxServers`/`spareSlots` — минимум и максимум облачных
 *   серверов и запас свободных мест сверх очереди (0–11 — квота плавающих IP
 *   минус один служебный).
 * - `imageId`/`flavorId`/`volumeType`/`volumeGb` — образ диска (печатает
 *   `deploy/selectel/build-image.sh`), флейвор и тип/размер диска нового
 *   сервера.
 * - `deleteWindowStartMinute`/`deleteWindowEndMinute` — окно минут часа
 *   (0–59), когда разрешено удалять лишний сервер (конец уже оплаченного
 *   часа — удаление раньше не экономит).
 * - `activeTimeoutMinutes` — сколько ждать, что сервер станет ACTIVE у
 *   Selectel, прежде чем считать создание неудачным (`failed`).
 * - `enrollTimeoutMinutes` — сколько ждать подключения агента по
 *   одноразовому коду после ACTIVE (= TTL кода подключения облачного
 *   сервера, `enrollCloudWorker` в `@cg/db`).
 * - `pricePerHourRub` — цена сервера в час для оценки расхода в админке
 *   (биллинг Selectel ролью member недоступен).
 * - `classId`/`regionId` — класс и регион, которые получают новые облачные
 *   серверы; `null` — не настроено, создание не начнётся.
 *
 * `minServers <= maxServers` и `deleteWindowStartMinute <= deleteWindowEndMinute`
 * проверяются самой схемой (иначе бессмысленные настройки прошли бы в БД).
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
    return issues;
  }),
);
export type CloudSettings = typeof CloudSettings.Type;

/** Значения по умолчанию, применяются, когда в `settings` нет записи `"cloud"`. */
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
};

/**
 * Дополняет сохранённое значение недостающими полями по умолчанию перед
 * декодированием — как `withSessionSettingsDefaults` (`settings.ts`): запись
 * прежней версии сохраняет заданные администратором поля, а не откатывается
 * целиком к значениям по умолчанию. Не объект — как есть.
 */
export const withCloudSettingsDefaults = (value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...defaultCloudSettings, ...value }
    : value;

/**
 * Однократная инфраструктура облака (сеть, подсеть, роутер с внешним шлюзом,
 * группа безопасности) — цикл автомасштабирования находит эти объекты по
 * имени с меткой установки и создаёт недостающие при включении, id
 * кэшируются в статусе облака, чтобы не искать их на каждом тике.
 */
export const CloudInfra = Schema.Struct({
  networkId: Schema.String,
  subnetId: Schema.String,
  routerId: Schema.String,
  securityGroupId: Schema.String,
  externalNetworkId: Schema.String,
});
export type CloudInfra = typeof CloudInfra.Type;

/**
 * Статус облака — последняя проверка Selectel циклом автомасштабирования, для
 * админки (блок «Облако Selectel»). Названо `CloudProviderStatus`, а не
 * `CloudStatus` — это имя уже занято в `library.ts` (статус установки игры
 * на сервере стриминга, другой смысл «облака»).
 * - `checkedAt` — момент последней проверки.
 * - `error` — последняя ошибка Selectel (нет ресурсов, квота, ошибка API);
 *   `null` — её нет.
 * - `pausedUntil` — создание серверов приостановлено до этого момента
 *   (нарастающая задержка после ошибки); `null` — не приостановлено.
 * - `tokenExpiresAt` — когда истекает текущий токен Keystone/панели.
 * - `floatingIpQuota` — квота плавающих IP проекта; `null` — не узнавали.
 * - `infra` — id однократной инфраструктуры (`CloudInfra`); `null` — ещё не
 *   создана.
 * - `createFailures` — сколько созданий подряд провалилось (шаг нарастающей
 *   задержки `pausedUntil`: после n-й ошибки пауза min(30 с × 2^(n−1),
 *   10 мин)); сбрасывается в 0, когда какой-нибудь сервер становится `ready`.
 *   Нет в записи прежней версии — 0.
 * - `errorKind` — вид ошибки Selectel из `error` (`auth`, `quota`,
 *   `capacity`, `notConfigured`, `api`); `null` — ошибки нет или она не от
 *   Selectel (не задан образ, класс и т. п.). По нему цикл облака и
 *   планировщик решают, может ли облако сейчас создавать серверы
 *   (`cloudCanCreate`: после `auth`/`quota`/`notConfigured` — нет). Нет в
 *   записи прежней версии — `null`.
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
 * Состояния облачного сервера (решение исполнителя спеки): `requested`
 * (запись создана, Selectel ещё не вызван) → `creating` (сервер заказан) →
 * `booting` (сервер ACTIVE, ждём подключения агента) → `ready` (агент
 * подключился, сервер берёт сессии/установки) → `draining` (помечен на
 * удаление, новые сессии/установки не берёт) → `deleting` (идёт удаление в
 * Selectel) → `deleted` (удалён, строка остаётся для истории); `failed` —
 * сбой на любом шаге (причина — отдельное поле), дальше тоже удаление.
 * Совпадают с `cloudServerStates` в `@cg/db`.
 */
export const CloudServerState = Schema.Literals([
  "requested",
  "creating",
  "booting",
  "ready",
  "draining",
  "deleting",
  "deleted",
  "failed",
]);
export type CloudServerState = typeof CloudServerState.Type;
