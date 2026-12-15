import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";
import { epicAccountStates, epicLoginStates } from "./literals";

/**
 * Искусственный диапазон: у игр EGS нет числового appId. Лежит ниже `OWN_APP_ID_MIN`,
 * чтобы не пересекаться со своими играми.
 */
export const EGS_APP_ID_MIN = 1_800_000_000;
export const EGS_APP_ID_MAX = 1_899_999_999;

export const isEgsAppId = (appId: number): boolean =>
  appId >= EGS_APP_ID_MIN && appId <= EGS_APP_ID_MAX;

export const egsSettingsKey = "egs";

/** Выключенный магазин скрывает игры EGS и не даёт новой привязки; старые привязки остаются. */
export const EgsSettings = Schema.Struct({ enabled: Schema.Boolean });
export type EgsSettings = typeof EgsSettings.Type;

const defaultEgsSettings: EgsSettings = { enabled: false };

/** Запись прежней версии сохраняет поля админа, а не откатывается целиком к умолчаниям. */
export const withEgsSettingsDefaults = (raw: unknown): EgsSettings =>
  Schema.decodeUnknownSync(EgsSettings)(
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? { ...defaultEgsSettings, ...raw }
      : defaultEgsSettings,
  );

export const epicDisabledReason = "Epic Games временно отключён";

export const epicRelinkReason =
  "Подключите Epic Games заново в настройках аккаунта";

/** Показывается вместо кнопки запуска. */
export const egsNotRunnableReason = "Эта игра не запускается в GameCrate";

/** Обмен device code на токен Epic не удался. */
export const epicExchangeFailedReason =
  "Не удалось войти в Epic Games. Попробуйте ещё раз";

const EPIC_CORRECTIVE_PREFIX = "Epic Games просит ";

/** Известные `correctiveAction` Epic; остальные — общими словами. */
const epicCorrectiveActions: Readonly<Record<string, string>> = {
  PRIVACY_POLICY_ACCEPTANCE: "принять политику конфиденциальности",
  DATE_OF_BIRTH: "указать дату рождения",
  DISPLAY_NAME_CHANGE: "выбрать отображаемое имя",
};

/**
 * Epic не пускает аккаунт, пока владелец не сделает что-то на epicgames.com
 * (`corrective_action_required`): повтор без этого бесполезен.
 */
export const epicCorrectiveActionReason = (action: string | null): string =>
  `${EPIC_CORRECTIVE_PREFIX}${
    (action === null ? undefined : epicCorrectiveActions[action]) ??
    "подтвердить данные аккаунта"
  }`;

export const isEpicCorrectiveActionReason = (reason: string): boolean =>
  reason.startsWith(EPIC_CORRECTIVE_PREFIX);

/** Страница аккаунта Epic: после входа она сама показывает, что нужно принять или заполнить. */
export const EPIC_ACCOUNT_URL = "https://www.epicgames.com/account/personal";

export const epicAccountTakenReason =
  "Этот аккаунт Epic уже подключён к другому профилю";

/** Epic не выдал код устройства. */
export const epicLoginRetryReason =
  "Не удалось получить код. Попробуйте ещё раз";

/**
 * Привязка по device code: `pending` — кода ещё нет, `waiting` — ждём подтверждения на
 * странице Epic, `cancelled` — игрок отменил сам (`epic.linkCancel`).
 */
export const EpicLoginStatus = Schema.Literals(epicLoginStates);
export type EpicLoginStatus = typeof EpicLoginStatus.Type;

/** `null` в полях кода — код не выдан; `expiresAt` — ISO 8601; `reason` — только у `failed`. */
export const EpicLoginView = Schema.Struct({
  status: EpicLoginStatus,
  userCode: Schema.NullOr(Schema.String),
  verifyUrl: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
});
export type EpicLoginView = typeof EpicLoginView.Type;

/** `relink` — токен протух или отозван; библиотека Epic недоступна до новой привязки. */
export const EpicAccountState = Schema.Literals(epicAccountStates);
export type EpicAccountState = typeof EpicAccountState.Type;

/** `syncedAt` — ISO 8601 последней успешной синхронизации, `null` — не было. */
export const EpicAccountView = Schema.Struct({
  displayName: Schema.String,
  state: EpicAccountState,
  syncedAt: Schema.NullOr(Schema.String),
  syncing: Schema.Boolean,
});
export type EpicAccountView = typeof EpicAccountView.Type;

/** `account: null` — не привязан. */
export const EpicStatus = Schema.Struct({
  enabled: Schema.Boolean,
  account: Schema.NullOr(EpicAccountView),
});
export type EpicStatus = typeof EpicStatus.Type;

export class EpicDisabled extends Schema.TaggedError<EpicDisabled>()(
  "EpicDisabled",
  {},
) {}

export class EpicNotLinked extends Schema.TaggedError<EpicNotLinked>()(
  "EpicNotLinked",
  {},
) {}

/** Попытки нет или она чужая. */
export class EpicLoginNotFound extends Schema.TaggedError<EpicLoginNotFound>()(
  "EpicLoginNotFound",
  {},
) {}

/**
 * Без `attemptId`, в отличие от `steamLogin.*`: у пользователя одна попытка привязки за раз.
 * `epic.linkCancel` и `epic.unlink` без попытки или аккаунта — не ошибка.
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
