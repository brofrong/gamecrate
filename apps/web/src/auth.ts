// Клиент Better Auth: вход по коду на email, через соцпровайдеров (Google/Яндекс/Telegram/
// Pocket ID), одноразовый токен входа в десктоп-приложение, привязка/отвязка способов входа в
// профиле, выход.
// Адрес не задаём: клиент ходит на `/api/auth` того же origin (в dev — через прокси dev.ts).
import { steamOpenIDClient } from "better-auth-steam/client";
import { createAuthClient } from "better-auth/client";
import { emailOTPClient, oneTimeTokenClient } from "better-auth/client/plugins";
import { homePath } from "@/shared/lib/desktop";

export const authClient = createAuthClient({
  plugins: [steamOpenIDClient(), emailOTPClient(), oneTimeTokenClient()],
});

/** Соцпровайдеры входа/привязки через `signIn.social`/`linkSocial` (без Steam — у него свой поток, и он только привязка). */
export type SocialProvider = "google" | "yandex" | "telegram" | "pocket-id";

/** Вход через соцпровайдера; `next` — куда вернуться после успеха (см. `safeNext`). */
export const signInWithProvider = (provider: SocialProvider, next: string) =>
  authClient.signIn.social({
    provider,
    callbackURL: next,
    errorCallbackURL: "/login",
  });

/**
 * Одноразовый токен входа в десктоп-приложение для того, кто вошёл в этом браузере
 * (`/login/desktop`). Без сессии — `{ error: "UNAUTHORIZED" }`. Токен не логируем.
 */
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

/**
 * Кто вошёл в этом браузере (`/login/desktop` спрашивает подтверждение входа в приложение):
 * `label` — почта, а без неё имя. Без сессии — `guest`, сбой запроса — `failed`.
 */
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

/**
 * Обмен токена из ссылки `gamecrate://auth` на cookie сессии в окне приложения
 * (`/login/desktop/finish`). Токен уходит в теле POST, не в URL.
 */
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

/** Отправляет код для входа на email (`type: "sign-in"` — тот же код используется в `/login`). */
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

/** Вход по коду, присланному `sendEmailCode`. */
export const signInWithEmailCode = async (
  email: string,
  otp: string,
): Promise<{ error: string | null }> => {
  const { error } = await authClient.signIn.emailOtp({ email, otp });
  return { error: error ? (error.code ?? "UNKNOWN") : null };
};

/** Привязка соцпровайдера к уже вошедшему пользователю из `/profile`. */
export const linkProvider = (provider: SocialProvider) =>
  authClient.linkSocial({
    provider,
    callbackURL: "/profile",
    errorCallbackURL: "/profile",
  });

/**
 * Отвязка способа входа. `id` — id ряда `account` в нашей БД (Better Auth ищет по
 * нему, хоть поле тела и зовётся `accountId`), не id у провайдера. Правило
 * последнего способа входа сервер проверяет сам.
 */
export const unlinkProvider = async (
  id: string,
): Promise<{ error: string | null }> => {
  const { error } = await authClient.unlinkAccount({ accountId: id });
  return { error: error ? (error.code ?? "UNKNOWN") : null };
};

/** Привязка Steam к уже вошедшему пользователю (вход через Steam отключён — только привязка). */
export const linkSteam = (callbackURL: string) =>
  authClient.steam.link({ callbackURL, errorCallbackURL: callbackURL });

/** Привязанные способы входа текущего пользователя — для `/profile`. */
export const listLinkedAccounts = async (): Promise<
  ReadonlyArray<{ id: string; providerId: string; accountId: string }>
> => {
  const { data } = await authClient.listAccounts();
  return data ?? [];
};

/** Запрос смены email: код уходит на новый адрес, подтверждается `confirmEmailChange`. */
export const requestEmailChange = (newEmail: string) =>
  authClient.emailOtp.requestEmailChange({ newEmail });

/** Подтверждение смены email кодом, присланным `requestEmailChange`. */
export const confirmEmailChange = (newEmail: string, otp: string) =>
  authClient.emailOtp.changeEmail({ newEmail, otp });

/**
 * Выход. Сессия RPC-сокета привязана к cookie апгрейда, поэтому после выхода
 * перезагружаем страницу — новый сокет откроется уже без сессии.
 */
export const signOut = async () => {
  await authClient.signOut();
  window.location.assign(homePath());
};
