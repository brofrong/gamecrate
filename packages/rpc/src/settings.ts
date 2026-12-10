import { Schema } from "effect";

export const sessionSettingsKey = "session";

/**
 * Применяются на лету, в том числе к уже идущим таймерам.
 * - `idleGraceMinutes` — время ответить на предупреждение о простое.
 * - `disconnectGraceMinutes` — ожидание возврата после отключения.
 * - `steamLoginTimeoutSeconds` — сколько установщик ждёт входа клиента Steam, считая от начала
 *   попытки входа, а не от старта клиента (до попытки действует `STEAM_CLIENT_START_TIMEOUT`
 *   агента); не дождался — `InstallFailed` «Войдите в Steam».
 * - `startDialogCeilingMinutes` — таймаут запуска, пока на экране окно клиента Steam:
 *   `max(startDialogCeilingMinutes, startTimeoutMinutes)`.
 */
export const SessionSettings = Schema.Struct({
  idleWarningMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 120 }),
  ),
  idleGraceMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 30 }),
  ),
  disconnectGraceMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 60 }),
  ),
  startTimeoutMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 5, maximum: 60 }),
  ),
  installTimeoutMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 10, maximum: 720 }),
  ),
  steamLoginTimeoutSeconds: Schema.Int.check(
    Schema.isBetween({ minimum: 30, maximum: 600 }),
  ),
  startDialogCeilingMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 10, maximum: 120 }),
  ),
});
export type SessionSettings = typeof SessionSettings.Type;

/** Когда в `settings` нет записи `"session"`. */
export const defaultSessionSettings: SessionSettings = {
  idleWarningMinutes: 15,
  idleGraceMinutes: 2,
  disconnectGraceMinutes: 5,
  startTimeoutMinutes: 15,
  installTimeoutMinutes: 180,
  steamLoginTimeoutSeconds: 90,
  startDialogCeilingMinutes: 30,
};

/**
 * Дополняет запись умолчаниями до декодирования: в записи старой версии без нового поля
 * иначе все заданные админом таймеры откатились бы к умолчаниям.
 */
export const withSessionSettingsDefaults = (value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...defaultSessionSettings, ...value }
    : value;
