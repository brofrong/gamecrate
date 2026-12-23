import { Api } from "@/shared/rpc";

const profileKeys = ["profile"] as const;

export const profileAtom = Api.query("profile.get", undefined, {
  reactivityKeys: profileKeys,
});

export const signOutDeviceAtom = Api.mutation("profile.signOutDevice");
export const signOutDeviceArgs = (id: string) => ({
  payload: { id },
  reactivityKeys: profileKeys,
});

export const signOutOthersAtom = Api.mutation("profile.signOutOthers");
export const signOutOthersArgs = {
  payload: undefined,
  reactivityKeys: profileKeys,
} as const;

/** Проверяет, что удалять можно, и шлёт код на почту. */
export const requestDeletionAtom = Api.mutation("profile.requestDeletion");

export const deleteAccountAtom = Api.mutation("profile.delete");
