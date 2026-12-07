// Может ли облако сейчас создавать серверы (итоговое ревью, Important 5).
// Одно правило на двоих: цикл `CloudScaler` (создавать ли по спросу) и
// планировщик (шаг «d»: ждать облачный сервер или ставить игру на занятый
// `gamestore`). Раньше планировщик смотрел только на `enabled` и максимум —
// и при паузе, без учётных данных или без образа игрок ждал сервер, который
// никто не создаст.
import type { CloudProviderStatus, CloudSettings } from "@cg/rpc";

/** Чего не хватает в настройках для создания сервера; всё есть — `null`. */
export const missingConfig = (settings: CloudSettings): string | null => {
  const missing = [
    settings.imageId.trim() === "" ? "образ диска" : null,
    settings.classId === null ? "класс" : null,
    settings.regionId === null ? "регион" : null,
  ].filter((m) => m !== null);
  return missing.length === 0
    ? null
    : `Облако: не задан ${missing.join(" / ")} облачных серверов`;
};

/**
 * Ошибки Selectel, которые не проходят сами за паузу: нет доступа или
 * учётных данных, кончилась квота. Пока такая ошибка в статусе, облако не
 * растёт (её снимет следующий тик, если вызовы снова пройдут).
 */
const STICKY_ERRORS: ReadonlySet<CloudProviderStatus["errorKind"]> = new Set([
  "auth",
  "notConfigured",
  "quota",
]);

/**
 * Облако может создать сервер: включено, в настройках есть образ, класс и
 * регион, учётные данные Selectel заданы (`configured`), нет паузы после
 * ошибок (`pausedUntil` в будущем) и в статусе нет «липкой» ошибки
 * (`auth`/`notConfigured`/`quota`). Максимум серверов здесь не проверяется —
 * его каждый вызывающий считает по своим строкам.
 */
export const cloudCanCreate = (
  settings: CloudSettings,
  status: CloudProviderStatus,
  configured: boolean,
  now: Date,
): boolean =>
  settings.enabled &&
  missingConfig(settings) === null &&
  configured &&
  !(status.pausedUntil !== null && new Date(status.pausedUntil) > now) &&
  !STICKY_ERRORS.has(status.errorKind);
