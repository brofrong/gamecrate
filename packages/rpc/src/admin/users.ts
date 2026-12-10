// Пользователи, их тарифы и привязки (`admin.users.*`).
import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { Role } from "../auth";
import { EpicAccountState } from "../egs";
import { Tariff } from "../tariffs";
import { IntBetween, NonNegativeInt } from "./common";

/** Привязанный аккаунт Epic Games; `syncedAt` — `null`, синхронизации ещё не было. */
export const AdminUserEpic = Schema.Struct({
  displayName: Schema.String,
  state: EpicAccountState,
  syncedAt: Schema.NullOr(Schema.String),
});
export type AdminUserEpic = typeof AdminUserEpic.Type;

/**
 * Пользователь для админки. `email` — только настоящий (синтетический
 * Steam/Telegram — `null`, см. `isSyntheticEmail`). `providers` — способы
 * входа по алфавиту, без секретов и имён аккаунтов. `playedSeconds` — игровое
 * время за всё время, как в `TimeRepo`. `blockedAt` — блокировка запрещает не
 * вход на сайт, а только игровую сессию. `steamLoginResetPending` — ждёт
 * сброса входа Steam в контейнере оркестратором. `tariffName` — последняя
 * действующая выдача, иначе тариф по умолчанию, иначе «Базовый». `steamId` —
 * SteamID64, без Steam — `null`. `lastSessionAt` — `max(sessions.created_at)`.
 */
export const AdminUser = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.NullOr(Schema.String),
  role: Role,
  providers: Schema.Array(Schema.String),
  steamId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  lastSessionAt: Schema.NullOr(Schema.String),
  playedSeconds: NonNegativeInt,
  profileSizeBytes: Schema.NullOr(Schema.Number),
  profileVersion: Schema.NullOr(Schema.Int),
  blockedAt: Schema.NullOr(Schema.String),
  steamLoginResetPending: Schema.Boolean,
  activeSession: Schema.Boolean,
  tariffName: Schema.String,
  epic: Schema.NullOr(AdminUserEpic),
});
export type AdminUser = typeof AdminUser.Type;

/**
 * Тариф, остаток минут и история выдач и начислений. `tariff` — полная форма
 * действующего тарифа, в том числе встроенного `FALLBACK_TARIFF`
 * (`isDefault: true, archived: false, priceRub: null`).
 * `remainingMinutes = floor(remainingMs / 60000)`, `null` — безлимит, долг
 * между тиками показывается нулём. `grants`/`credits` — новые сверху;
 * `grantedBy` — `null` для покупки, системной выдачи или удалённого админа.
 */
export const AdminUserPlan = Schema.Struct({
  tariff: Tariff,
  grantEndsAt: Schema.NullOr(Schema.String),
  periodEndsAt: Schema.String,
  remainingMinutes: Schema.NullOr(Schema.Int),
  grants: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      tariffName: Schema.String,
      startsAt: Schema.String,
      endsAt: Schema.NullOr(Schema.String),
      grantedBy: Schema.NullOr(Schema.String),
    }),
  ),
  credits: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      minutes: Schema.Int,
      comment: Schema.String,
      createdAt: Schema.String,
      grantedBy: Schema.NullOr(Schema.String),
    }),
  ),
});
export type AdminUserPlan = typeof AdminUserPlan.Type;

export const usersRpcs = {
  // Новые сверху.
  list: Rpc.make("admin.users.list", { success: Schema.Array(AdminUser) }),
  // Себе — `"self"`, роль не меняется.
  setRole: Rpc.make("admin.users.setRole", {
    payload: Schema.Struct({ userId: Schema.String, role: Role }),
    success: Schema.Literals(["ok", "self", "notFound"]),
  }),
  // Блокировка ещё и просит остановить все активные сессии пользователя.
  setBlocked: Rpc.make("admin.users.setBlocked", {
    payload: Schema.Struct({
      userId: Schema.String,
      blocked: Schema.Boolean,
    }),
    success: Schema.Literals(["ok", "self", "notFound"]),
  }),
  // Только отметка для оркестратора: `steam_id` и `account` не трогает.
  resetSteamLogin: Rpc.make("admin.users.resetSteamLogin", {
    payload: Schema.Struct({ userId: Schema.String }),
    success: Schema.Boolean,
  }),
  plan: Rpc.make("admin.users.plan", {
    payload: Schema.Struct({ userId: Schema.String }),
    success: Schema.NullOr(AdminUserPlan),
  }),
  // Новая выдача заменяет действующую: та закрывается текущим моментом, новая
  // открывается с него же. `endsAt <= now` — `"badEnd"`.
  grantTariff: Rpc.make("admin.users.grantTariff", {
    payload: Schema.Struct({
      userId: Schema.String,
      tariffId: Schema.String,
      endsAt: Schema.NullOr(Schema.String),
    }),
    success: Schema.Literals(["ok", "notFound", "archived", "badEnd"]),
  }),
  // Закрыть действующую выдачу (пользователь падает на тариф по умолчанию);
  // её нет — `"none"`.
  revokeTariff: Rpc.make("admin.users.revokeTariff", {
    payload: Schema.Struct({ userId: Schema.String }),
    success: Schema.Literals(["ok", "none"]),
  }),
  // Ручное начисление минут с комментарием.
  addMinutes: Rpc.make("admin.users.addMinutes", {
    payload: Schema.Struct({
      userId: Schema.String,
      minutes: IntBetween(1, 100_000),
      comment: Schema.String.check(Schema.isMaxLength(200)),
    }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
  // Тот же `unlink`, что у игрока (`epic.unlink`): оставляет `sealed` в
  // `epic_revocations` для оркестратора. Нет привязки — не ошибка.
  resetEpic: Rpc.make("admin.users.resetEpic", {
    payload: Schema.Struct({ userId: Schema.String }),
  }),
};
