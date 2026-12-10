// Тарифы и пакеты часов (`admin.tariffs.*`, `admin.hourPacks.*`).
import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { HourPack, HourPackInput, Tariff, TariffInput } from "../tariffs";

export const tariffsRpcs = {
  // `queue_priority asc, name asc`.
  list: Rpc.make("admin.tariffs.list", { success: Schema.Array(Tariff) }),
  // Новый тариф — не по умолчанию и не архивный.
  create: Rpc.make("admin.tariffs.create", {
    payload: Schema.Struct({ input: TariffInput }),
    success: Schema.Literals(["ok", "duplicate"]),
  }),
  // `isDefault` и `archived` не меняет.
  update: Rpc.make("admin.tariffs.update", {
    payload: Schema.Struct({ id: Schema.String, input: TariffInput }),
    success: Schema.Literals(["ok", "duplicate", "notFound"]),
  }),
  // Флаг переносится со старого тарифа одной транзакцией; архивный тариф —
  // `"archived"`.
  setDefault: Rpc.make("admin.tariffs.setDefault", {
    payload: Schema.Struct({ id: Schema.String }),
    success: Schema.Literals(["ok", "archived", "notFound"]),
  }),
  // Тариф по умолчанию архивировать нельзя — `"isDefault"`.
  setArchived: Rpc.make("admin.tariffs.setArchived", {
    payload: Schema.Struct({ id: Schema.String, archived: Schema.Boolean }),
    success: Schema.Literals(["ok", "isDefault", "notFound"]),
  }),
};

// Пакеты часов — докупка сверх тарифа.
export const hourPacksRpcs = {
  list: Rpc.make("admin.hourPacks.list", { success: Schema.Array(HourPack) }),
  // Имя не уникально, поэтому только `"ok"`.
  create: Rpc.make("admin.hourPacks.create", {
    payload: Schema.Struct({ input: HourPackInput }),
    success: Schema.Literal("ok"),
  }),
  update: Rpc.make("admin.hourPacks.update", {
    payload: Schema.Struct({ id: Schema.String, input: HourPackInput }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
  setArchived: Rpc.make("admin.hourPacks.setArchived", {
    payload: Schema.Struct({ id: Schema.String, archived: Schema.Boolean }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
};
