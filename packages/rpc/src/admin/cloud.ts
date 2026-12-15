import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { CloudProviderStatus, CloudServerState, CloudSettings } from "../cloud";

/**
 * `workerId: null`, пока сервер `requested`. `busy` — держит слот сессии, резерв под установку
 * или ведёт установку: «Удалить сейчас» удалит его только после этой работы; при
 * `deleteRequested` повторный запрос не ошибка. Удалённые (`deleted`) сюда не входят — они в архиве.
 * `sharedLibrary` — сервер создан в режиме общей библиотеки.
 */
export const AdminCloudServer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  workerId: Schema.NullOr(Schema.String),
  state: CloudServerState,
  publicIp: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  readyAt: Schema.NullOr(Schema.String),
  deletedAt: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  deleteRequested: Schema.Boolean,
  sharedLibrary: Schema.Boolean,
});
export type AdminCloudServer = typeof AdminCloudServer.Type;

/**
 * Место в общей библиотеке. `measured: false` — живых серверов общего режима нет, и это оценка:
 * объём из настроек минус опубликованное (чужие файлы на диске не видны).
 */
export const AdminSharedSpace = Schema.Struct({
  usedBytes: Schema.Number,
  freeBytes: Schema.Number,
  totalBytes: Schema.Number,
  measured: Schema.Boolean,
});
export type AdminSharedSpace = typeof AdminSharedSpace.Type;

/**
 * `status: null` — автомасштабирование ещё ни разу не проверило Selectel. `spend` — оценка
 * по своему прайсу (`billedHours`) за сегодня и месяц по Москве, не счёт: биллинг Selectel
 * ролью member недоступен. `sharedSpace: null` — общая библиотека выключена в настройках.
 */
export const AdminCloudView = Schema.Struct({
  settings: CloudSettings,
  status: Schema.NullOr(CloudProviderStatus),
  servers: Schema.Array(AdminCloudServer),
  spend: Schema.Struct({ todayRub: Schema.Int, monthRub: Schema.Int }),
  archivedCount: Schema.Int,
  sharedSpace: Schema.NullOr(AdminSharedSpace),
});
export type AdminCloudView = typeof AdminCloudView.Type;

/** Удалённый облачный сервер в архиве; `workerId: null` — сервер не дожил до подключения агента. */
export const AdminCloudArchiveServer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  workerId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  readyAt: Schema.NullOr(Schema.String),
  deletedAt: Schema.String,
  error: Schema.NullOr(Schema.String),
});
export type AdminCloudArchiveServer = typeof AdminCloudArchiveServer.Type;

export const cloudRpcs = {
  get: Rpc.make("admin.cloud.get", { success: AdminCloudView }),
  // Последние 100 удалённых по `deletedAt`, новые первыми.
  archive: Rpc.make("admin.cloud.archive", {
    success: Schema.Array(AdminCloudArchiveServer),
  }),
  // Класс/регион заданы и не найдены — `"classNotFound"`/`"regionNotFound"`;
  // квота плавающих IP известна и `maxServers > floatingIpQuota − 1` —
  // `"maxAboveQuota"`. Остальные ограничения проверяет схема `CloudSettings`.
  update: Rpc.make("admin.cloud.update", {
    payload: CloudSettings,
    success: Schema.Union([
      CloudSettings,
      Schema.Literals(["classNotFound", "regionNotFound", "maxAboveQuota"]),
    ]),
  }),
  // Новый `requested`, если «живых» меньше `maxServers`. Проверка и вставка —
  // одна транзакция с advisory-локом: при READ COMMITTED два одновременных
  // клика иначе оба прошли бы проверку.
  addServer: Rpc.make("admin.cloud.addServer", {
    success: Schema.Literals(["ok", "atMax"]),
  }),
  // Только отметка: сервер удалит цикл автомасштабирования, когда он
  // освободится. Повтор не ошибка.
  deleteServer: Rpc.make("admin.cloud.deleteServer", {
    payload: Schema.Struct({ id: Schema.String }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
};
