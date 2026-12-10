// Может ли облако сейчас создавать серверы — одно правило для `CloudScaler` и
// планировщика: иначе при паузе, без учётных данных или без образа игрок ждал
// бы сервер, который никто не создаст.
import type { CloudProviderStatus, CloudSettings } from "@cg/rpc";

/** Всё есть — `null`. */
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
 * Ошибки Selectel, которые не проходят сами за паузу; пока такая в статусе,
 * облако не растёт (снимет следующий успешный тик).
 */
const STICKY_ERRORS: ReadonlySet<CloudProviderStatus["errorKind"]> = new Set([
  "auth",
  "notConfigured",
  "quota",
]);

/** Максимум серверов здесь не проверяется — каждый вызывающий считает его по своим строкам. */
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
