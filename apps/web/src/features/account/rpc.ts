import { Api, libraryKeys } from "@/shared/rpc";

/** Отменяет прежнюю активную попытку. */
export const startSteamLoginAtom = Api.mutation("steamLogin.start");

/** Опрашивается вручную, не атомом-запросом. */
export const steamLoginStatusAtom = Api.mutation("steamLogin.status");

/** Ключ реактивности аккаунта Epic Games: отвязка/обновление библиотеки обновляют `epic.status`. */
const epicKeys = ["epic"] as const;

export const epicStatusAtom = Api.query("epic.status", undefined, {
  reactivityKeys: epicKeys,
});

/** Device code. */
export const startEpicLoginAtom = Api.mutation("epic.linkStart");

/** Опрашивается вручную, не атомом-запросом. */
export const epicLoginStatusAtom = Api.mutation("epic.linkStatus");

/** Диалог закрыли, пока код не подтверждён. */
export const cancelEpicLoginAtom = Api.mutation("epic.linkCancel");

export const unlinkEpicAtom = Api.mutation("epic.unlink");
export const unlinkEpicArgs = {
  payload: undefined,
  reactivityKeys: epicKeys,
} as const;

export const refreshEpicAtom = Api.mutation("epic.refresh");
export const refreshEpicArgs = {
  payload: undefined,
  reactivityKeys: [...epicKeys, ...libraryKeys],
} as const;
