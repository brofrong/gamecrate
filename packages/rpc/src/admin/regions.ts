// Регионы игровых серверов (`admin.regions.*`).
import { Schema } from "effect";
import { Rpc } from "effect/rpc";

/**
 * Регион для админки. `position` задаёт админ: порядок в админке и запасной
 * порядок выбора региона без пинга. `workers` — сколько серверов привязано
 * (регион с серверами не удалить).
 */
export const AdminRegion = Schema.Struct({
  id: Schema.String,
  code: Schema.String,
  name: Schema.String,
  position: Schema.Int,
  workers: Schema.Int,
});
export type AdminRegion = typeof AdminRegion.Type;

export const regionsRpcs = {
  // `position asc, name asc`.
  list: Rpc.make("admin.regions.list", { success: Schema.Array(AdminRegion) }),
  // Код не по `REGION_CODE_PATTERN` — `"invalid"`.
  create: Rpc.make("admin.regions.create", {
    payload: Schema.Struct({ code: Schema.String, name: Schema.String }),
    success: Schema.Union([
      AdminRegion,
      Schema.Literals(["codeTaken", "invalid"]),
    ]),
  }),
  update: Rpc.make("admin.regions.update", {
    payload: Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      position: Schema.Int,
    }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
  // У региона есть серверы — `"notEmpty"`.
  delete: Rpc.make("admin.regions.delete", {
    payload: Schema.Struct({ id: Schema.String }),
    success: Schema.Literals(["ok", "notEmpty", "notFound"]),
  }),
};
