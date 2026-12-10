// Атомы RPC привязок аккаунта: вход в Steam по QR и аккаунт Epic Games.
import { Api, libraryKeys } from "@/shared/rpc";

/** Завести новую попытку входа в Steam по QR (отменяет прежнюю активную). */
export const startSteamLoginAtom = Api.mutation("steamLogin.start");

/** Текущее состояние попытки входа в Steam по QR — опрашивается вручную, не атомом-запросом. */
export const steamLoginStatusAtom = Api.mutation("steamLogin.status");

/** Ключ реактивности аккаунта Epic Games: отвязка/обновление библиотеки обновляют `epic.status`. */
const epicKeys = ["epic"] as const;

/** Включён ли магазин Epic Games и привязанный аккаунт игрока (строка «Epic Games» в профиле). */
export const epicStatusAtom = Api.query("epic.status", undefined, {
  reactivityKeys: epicKeys,
});

/** Завести попытку привязки аккаунта Epic (device code). */
export const startEpicLoginAtom = Api.mutation("epic.linkStart");

/** Текущее состояние попытки привязки Epic — опрашивается вручную, не атомом-запросом. */
export const epicLoginStatusAtom = Api.mutation("epic.linkStatus");

/** Отменить попытку привязки Epic (диалог закрыли, пока код ещё не подтверждён). */
export const cancelEpicLoginAtom = Api.mutation("epic.linkCancel");

/** Отвязать аккаунт Epic («Отключить» в профиле). */
export const unlinkEpicAtom = Api.mutation("epic.unlink");
export const unlinkEpicArgs = {
  payload: undefined,
  reactivityKeys: epicKeys,
} as const;

/** Синхронизировать библиотеку Epic сейчас («Обновить библиотеку» в профиле). */
export const refreshEpicAtom = Api.mutation("epic.refresh");
export const refreshEpicArgs = {
  payload: undefined,
  reactivityKeys: [...epicKeys, ...libraryKeys],
} as const;
