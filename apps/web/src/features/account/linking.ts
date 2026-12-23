import type { LoginProviderId } from "@cg/rpc";
import { toast } from "sonner";
import {
  authErrorMessage,
  linkProvider,
  unlinkProvider,
} from "@/features/auth";
import type { LinkedAccount } from "./LoginMethods";

/** Steam сюда не ходит: его «Подключить» открывает `SteamQrLogin`, выход лишь сужает тип. */
export const handleLink = async (provider: LoginProviderId): Promise<void> => {
  if (provider === "steam") return;
  await linkProvider(provider);
};

/** Для Steam перезагружает ещё и `meAtom` — пропадёт `steamId`. */
export const handleUnlink = async (
  account: LinkedAccount,
  callbacks: { reloadAccounts: () => void; reloadMe: () => void },
): Promise<void> => {
  const { error } = await unlinkProvider(account.id);
  if (error) {
    toast.error(authErrorMessage(error));
    return;
  }
  callbacks.reloadAccounts();
  if (account.providerId === "steam") callbacks.reloadMe();
};
