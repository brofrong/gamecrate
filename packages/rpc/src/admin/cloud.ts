// Облако Selectel (`admin.cloud.*`).
import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { CloudProviderStatus, CloudServerState, CloudSettings } from "../cloud";

/**
 * Облачный сервер Selectel. `workerId` — `null`, пока сервер только
 * `requested`. `busy` — держит слот сессии, резерв под установку или ведёт
 * установку: такой сервер «Удалить сейчас» удаляет только после конца этой
 * работы. `deleteRequested` — повторный запрос не ошибка. Строки — «живые» и
 * удалённые за последние 7 дней.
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
});
export type AdminCloudServer = typeof AdminCloudServer.Type;

/**
 * Блок «Облако Selectel». `status` — `null`, пока автомасштабирование не
 * проверило Selectel ни разу. `spend` — оценка по своему прайсу
 * (`billedHours`) за сегодня и месяц по Москве, не счёт: биллинг Selectel
 * ролью member недоступен.
 */
export const AdminCloudView = Schema.Struct({
  settings: CloudSettings,
  status: Schema.NullOr(CloudProviderStatus),
  servers: Schema.Array(AdminCloudServer),
  spend: Schema.Struct({ todayRub: Schema.Int, monthRub: Schema.Int }),
});
export type AdminCloudView = typeof AdminCloudView.Type;

export const cloudRpcs = {
  get: Rpc.make("admin.cloud.get", { success: AdminCloudView }),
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
