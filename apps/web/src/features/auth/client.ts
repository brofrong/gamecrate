// Адрес не задаём: клиент ходит на `/api/auth` того же origin (в dev — через прокси dev.ts).
import { steamOpenIDClient } from "better-auth-steam/client";
import { createAuthClient } from "better-auth/client";
import { emailOTPClient, oneTimeTokenClient } from "better-auth/client/plugins";
import { homePath } from "@/shared/lib/desktop";

export const authClient = createAuthClient({
  plugins: [steamOpenIDClient(), emailOTPClient(), oneTimeTokenClient()],
});

/** Без Steam: у него свой поток, и он только привязка. */
export type SocialProvider = "google" | "yandex" | "telegram" | "pocket-id";

/** `next` — куда вернуться после успеха (см. `safeNext`). */
export const signInWithProvider = (provider: SocialProvider, next: string) =>
  authClient.signIn.social({
    provider,
    callbackURL: next,
    errorCallbackURL: "/login",
  });

/** Для `/login/desktop`. Без сессии — `{ error: "UNAUTHORIZED" }`. Токен не логируем. */
export const createDesktopToken = async (): Promise<
  { token: string } | { error: string }
> => {
  try {
    const { data, error } = await authClient.oneTimeToken.generate();
    if (data) return { token: data.token };
    return { error: error?.status === 401 ? "UNAUTHORIZED" : "FAILED" };
  } catch {
    return { error: "FAILED" };
  }
};

/** `label` — почта, а без неё имя. Без сессии — `guest`, сбой запроса — `failed`. */
export const currentAccount = async (): Promise<
  { kind: "signed-in"; label: string } | { kind: "guest" } | { kind: "failed" }
> => {
  try {
    const { data, error } = await authClient.getSession();
    if (error) return { kind: "failed" };
    if (!data) return { kind: "guest" };
    const { email, name } = data.user;
    return { kind: "signed-in", label: email || name };
  } catch {
    return { kind: "failed" };
  }
};

/** Токен из ссылки `gamecrate://auth` → cookie сессии. Токен уходит в теле POST, не в URL. */
export const exchangeDesktopToken = async (
  token: string,
): Promise<{ error: string | null }> => {
  try {
    const { error } = await authClient.oneTimeToken.verify({ token });
    return { error: error ? (error.code ?? "UNKNOWN") : null };
  } catch {
    return { error: "FAILED" };
  }
};

export const sendEmailCode = async (
  email: string,
): Promise<{ error: string | null }> => {
  try {
    const { error } = await authClient.emailOtp.sendVerificationOtp({
      email,
      type: "sign-in",
    });
    if (!error) return { error: null };
    if (error.status >= 500) return { error: "MAIL_FAILED" };
    return { error: error.code ?? "UNKNOWN" };
  } catch {
    return { error: "MAIL_FAILED" };
  }
};

export const signInWithEmailCode = async (
  email: string,
  otp: string,
): Promise<{ error: string | null }> => {
  const { error } = await authClient.signIn.emailOtp({ email, otp });
  return { error: error ? (error.code ?? "UNKNOWN") : null };
};

export const linkProvider = (provider: SocialProvider) =>
  authClient.linkSocial({
    provider,
    callbackURL: "/app/profile",
    errorCallbackURL: "/app/profile",
  });

/**
 * `id` — id ряда `account` в нашей БД (Better Auth ищет по нему, хоть поле и зовётся
 * `accountId`), не id у провайдера. Правило последнего способа входа сервер проверяет сам.
 */
export const unlinkProvider = async (
  id: string,
): Promise<{ error: string | null }> => {
  const { error } = await authClient.unlinkAccount({ accountId: id });
  return { error: error ? (error.code ?? "UNKNOWN") : null };
};

/** Вход через Steam отключён — только привязка. */
export const linkSteam = (callbackURL: string) =>
  authClient.steam.link({ callbackURL, errorCallbackURL: callbackURL });

export const listLinkedAccounts = async (): Promise<
  ReadonlyArray<{ id: string; providerId: string; accountId: string }>
> => {
  const { data } = await authClient.listAccounts();
  return data ?? [];
};

export const updateName = async (
  name: string,
): Promise<{ error: string | null }> => {
  const { error } = await authClient.updateUser({ name });
  return { error: error ? (error.code ?? "UNKNOWN") : null };
};

/** Код уходит на новый адрес, подтверждается `confirmEmailChange`. */
export const requestEmailChange = (newEmail: string) =>
  authClient.emailOtp.requestEmailChange({ newEmail });

export const confirmEmailChange = (newEmail: string, otp: string) =>
  authClient.emailOtp.changeEmail({ newEmail, otp });

/** Сессия RPC-сокета привязана к cookie апгрейда: перезагрузка открывает новый сокет без сессии. */
export const signOut = async () => {
  await authClient.signOut();
  window.location.assign(homePath());
};
