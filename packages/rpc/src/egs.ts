// Epic Games Store как второй магазин (план «Epic Games Store», 2026-12-07):
// диапазон appId каталога, настройки включения магазина и протокол привязки
// аккаунта Epic (device code), группа `epic.*`. Обработчики и включение в
// `AppRpcs` — отдельная задача (здесь только протокол, см. ruling контролёра
// задачи): иначе `RpcHandlers` (`apps/api/src/http.ts`) потребовал бы
// заглушки раньше времени.
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";

/**
 * Диапазон `appId` игр Epic Games Store в каталоге GameCrate (искусственный —
 * у игр EGS нет числового appId, как у Steam): ниже диапазона своих игр
 * (`OWN_APP_ID_MIN = 1_900_000_000`, `ownGames.ts`), чтобы диапазоны не
 * пересекались.
 */
export const EGS_APP_ID_MIN = 1_800_000_000;
export const EGS_APP_ID_MAX = 1_899_999_999;

/** appId в этом диапазоне — игра Epic Games Store, а не Steam-приложение и не своя игра. */
export const isEgsAppId = (appId: number): boolean =>
  appId >= EGS_APP_ID_MIN && appId <= EGS_APP_ID_MAX;

/** Ключ настроек Epic Games Store в таблице `settings`. */
export const egsSettingsKey = "egs";

/**
 * Настройки Epic Games Store (админка): `enabled` — магазин виден игрокам и
 * привязка аккаунта разрешена; выключен — игры EGS скрыты из каталога, новая
 * привязка аккаунта не начинается (уже привязанные аккаунты не трогаются).
 */
export const EgsSettings = Schema.Struct({ enabled: Schema.Boolean });
export type EgsSettings = typeof EgsSettings.Type;

/** Значения по умолчанию, применяются, когда в `settings` нет записи `"egs"`. */
const defaultEgsSettings: EgsSettings = { enabled: false };

/**
 * Дополняет сохранённое значение недостающими полями по умолчанию перед
 * декодированием — по образцу `withCloudSettingsDefaults` (`cloud.ts`): не
 * объект (в т. ч. `null`, когда записи ещё нет) — значения по умолчанию
 * целиком, иначе заданные администратором поля сохраняются.
 */
export const withEgsSettingsDefaults = (raw: unknown): EgsSettings =>
  Schema.decodeUnknownSync(EgsSettings)(
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? { ...defaultEgsSettings, ...raw }
      : defaultEgsSettings,
  );

/** Магазин EGS выключен в настройках (`EgsSettings.enabled: false`). */
export const epicDisabledReason = "Epic Games временно отключён";

/** Привязка аккаунта Epic протухла или отозвана — нужно подключить заново. */
export const epicRelinkReason =
  "Подключите Epic Games заново в настройках аккаунта";

/** Игру EGS не запустить в GameCrate — показывается вместо кнопки запуска. */
export const egsNotRunnableReason = "Эта игра не запускается в GameCrate";

/** Обмен device code на токен Epic не удался при привязке аккаунта. */
export const epicExchangeFailedReason =
  "Не удалось войти в Epic Games. Попробуйте ещё раз";

/** Аккаунт Epic уже привязан к другому профилю GameCrate. */
export const epicAccountTakenReason =
  "Этот аккаунт Epic уже подключён к другому профилю";

/** Epic не выдал код устройства при попытке начать привязку аккаунта. */
export const epicLoginRetryReason =
  "Не удалось получить код. Попробуйте ещё раз";

/**
 * Состояние попытки привязки аккаунта Epic (device code flow): `pending` —
 * попытка только создана, кода ещё нет; `waiting` — код есть, ждём, что
 * игрок подтвердит его на странице Epic; `done`/`expired`/`failed` — итог;
 * `cancelled` — игрок отменил сам (`epic.linkCancel`).
 */
export const EpicLoginStatus = Schema.Literals([
  "pending",
  "waiting",
  "done",
  "expired",
  "failed",
  "cancelled",
]);
export type EpicLoginStatus = typeof EpicLoginStatus.Type;

/**
 * Попытка привязки для экрана «Подключить Epic Games». `userCode`/`verifyUrl`
 * — код и адрес, которые нужно открыть и ввести (`null` — кода ещё нет,
 * `pending`); `expiresAt` — ISO 8601 истечения кода у Epic (`null` — код не
 * выдан); `reason` — причина `failed` (один из текстов выше), иначе `null`.
 */
export const EpicLoginView = Schema.Struct({
  status: EpicLoginStatus,
  userCode: Schema.NullOr(Schema.String),
  verifyUrl: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
});
export type EpicLoginView = typeof EpicLoginView.Type;

/**
 * Состояние привязанного аккаунта Epic: `ok` — токен действует; `relink` —
 * токен протух или отозван, библиотека Epic недоступна, пока игрок не
 * подключит аккаунт заново (`epicRelinkReason`).
 */
export const EpicAccountState = Schema.Literals(["ok", "relink"]);
export type EpicAccountState = typeof EpicAccountState.Type;

/**
 * Привязанный аккаунт Epic для экрана настроек аккаунта. `syncedAt` — ISO
 * 8601 последней успешной синхронизации библиотеки Epic (`null` — ещё не
 * было); `syncing` — синхронизация идёт сейчас.
 */
export const EpicAccountView = Schema.Struct({
  displayName: Schema.String,
  state: EpicAccountState,
  syncedAt: Schema.NullOr(Schema.String),
  syncing: Schema.Boolean,
});
export type EpicAccountView = typeof EpicAccountView.Type;

/** Статус Epic Games для текущего пользователя: включён ли магазин и привязанный аккаунт (`null` — не привязан). */
export const EpicStatus = Schema.Struct({
  enabled: Schema.Boolean,
  account: Schema.NullOr(EpicAccountView),
});
export type EpicStatus = typeof EpicStatus.Type;

/** Магазин EGS выключен в настройках — операция недоступна. */
export class EpicDisabled extends Schema.TaggedError<EpicDisabled>()(
  "EpicDisabled",
  {},
) {}

/** У пользователя нет привязанного аккаунта Epic. */
export class EpicNotLinked extends Schema.TaggedError<EpicNotLinked>()(
  "EpicNotLinked",
  {},
) {}

/** Попытки привязки нет (истекла/не начата) или она принадлежит другому пользователю. */
export class EpicLoginNotFound extends Schema.TaggedError<EpicLoginNotFound>()(
  "EpicLoginNotFound",
  {},
) {}

/**
 * Группа `epic.*` (привязка и статус аккаунта Epic Games, экран настроек
 * аккаунта) — по образцу `steamLogin.ts`, но привязка аккаунта целиком, а не
 * разовый вход для контейнера, поэтому без `attemptId`: у пользователя не
 * больше одной попытки одновременно. Обработчики и добавление в `AppRpcs` —
 * отдельная задача.
 * - `epic.status` — включён ли магазин и привязанный аккаунт игрока.
 * - `epic.linkStart` — начать привязку (запросить device code у Epic);
 *   магазин выключен — `EpicDisabled`.
 * - `epic.linkStatus` — опрос текущей попытки привязки; нет попытки —
 *   `EpicLoginNotFound`.
 * - `epic.linkCancel` — отменить попытку (не ошибка, если её уже нет).
 * - `epic.unlink` — отвязать аккаунт Epic (не ошибка, если его и не было).
 * - `epic.refresh` — синхронизировать библиотеку Epic сейчас; магазин
 *   выключен — `EpicDisabled`, аккаунт не привязан — `EpicNotLinked`.
 */
export const EpicRpcs = RpcGroup.make(
  Rpc.make("epic.status", { success: EpicStatus }),
  Rpc.make("epic.linkStart", { success: EpicLoginView, error: EpicDisabled }),
  Rpc.make("epic.linkStatus", {
    success: EpicLoginView,
    error: EpicLoginNotFound,
  }),
  Rpc.make("epic.linkCancel", {}),
  Rpc.make("epic.unlink", {}),
  Rpc.make("epic.refresh", {
    success: EpicStatus,
    error: Schema.Union([EpicDisabled, EpicNotLinked]),
  }),
).middleware(AuthMiddleware);
