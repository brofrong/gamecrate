// `admin.ping`, настройки сессий (`admin.settings.*`) и включатель магазина
// Epic Games Store (`admin.egs.*`).
import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { EgsSettings } from "../egs";
import { SessionSettings } from "../settings";

export const settingsRpcs = {
  ping: Rpc.make("admin.ping", { success: Schema.Literal("pong") }),
  // Нет записи — значения по умолчанию.
  get: Rpc.make("admin.settings.get", { success: SessionSettings }),
  // Возвращает сохранённое; значения вне диапазонов `SessionSettings`
  // отклоняет схема.
  update: Rpc.make("admin.settings.update", {
    payload: SessionSettings,
    success: SessionSettings,
  }),
  egsGet: Rpc.make("admin.egs.get", { success: EgsSettings }),
  // Выключение не отзывает привязанные аккаунты: оно запрещает новые
  // `epic.linkStart`/`epic.refresh` и показывает игрокам `epicDisabledReason`
  // вместо запуска/установки EGS-игр.
  egsUpdate: Rpc.make("admin.egs.update", {
    payload: EgsSettings,
    success: EgsSettings,
  }),
};
