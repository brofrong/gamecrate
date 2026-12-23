// Вход в десктоп-приложение идёт через системный браузер: Google и другие OAuth не пускают
// webview. Страницы — `routes/loginDesktop.tsx`, ссылку `gamecrate://` разбирает приложение
// (`apps/desktop/src-tauri/src/deep_link.rs`).
//
// `state` привязывает вход к окну, которое его начало: окно кладёт случайный `state` в свой
// `localStorage` (не `sessionStorage`: Android выгружает приложение, пока человек входит в
// браузере), он идёт через браузер (и OAuth) обратно в ссылке `gamecrate://auth`, и
// `/login/desktop/finish` меняет токен, только если `state` совпал. Иначе чужой сайт мог бы
// отдать приложению токен своей учётки (login CSRF).
import type { AuthProviders } from "@cg/rpc";
import type { SocialProvider } from "@/features/auth/client";

export const DESKTOP_ERROR_PATH = "/login?error=DESKTOP_TOKEN";

export const DESKTOP_STATE_KEY = "gamecrate.desktopLoginState";

const PROVIDER_KEY: Readonly<Record<SocialProvider, keyof AuthProviders>> = {
  google: "google",
  yandex: "yandex",
  telegram: "telegram",
  "pocket-id": "pocketId",
};

const STATE_TTL_MS = 30 * 60 * 1000;

/** Тот же формат, что пропускает приложение. */
const TOKEN = /^[A-Za-z0-9_-]{16,256}$/;

/** Тот же формат, что пропускает приложение. */
const STATE = /^[A-Za-z0-9_-]{16,128}$/;

export const validState = (raw: unknown): string | null =>
  typeof raw === "string" && STATE.test(raw) ? raw : null;

/** 32 случайных байта в base64url (43 символа). */
export const newDesktopState = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
};

/** Хранилище недоступно — исключение: вход без `state` не завершится, браузер открывать незачем. */
export const rememberDesktopState = (): string => {
  const state = newDesktopState();
  window.localStorage.setItem(
    DESKTOP_STATE_KEY,
    `${Date.now() + STATE_TTL_MS}.${state}`,
  );
  return state;
};

/** Из хранилища `state` удаляется в любом случае; просроченный — `null`. */
export const takeDesktopState = (): string | null => {
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(DESKTOP_STATE_KEY);
  } catch {
    // хранилище недоступно — значит, и сохранённого нет
  }
  try {
    window.localStorage.removeItem(DESKTOP_STATE_KEY);
  } catch {
    // нечего удалять
  }
  if (saved === null) return null;
  const [until, state] = saved.split(".");
  return Date.now() < Number(until) ? validState(state) : null;
};

/** Адрес — сайт, открытый в окне приложения. */
export const desktopLoginUrl = (
  provider: SocialProvider,
  state: string,
): string =>
  `${window.location.origin}/login/desktop?${new URLSearchParams({ provider, state })}`;

/** Возврат браузера после OAuth: сессия уже есть, осталось подтвердить вход. */
export const desktopDonePath = (state: string): string =>
  `/login/desktop?${new URLSearchParams({ done: "1", state })}`;

/** Только включённый на этой странице способ входа, иначе `null`. */
export const browserProvider = (
  raw: unknown,
  providers: AuthProviders,
): SocialProvider | null => {
  if (typeof raw !== "string" || !Object.hasOwn(PROVIDER_KEY, raw)) return null;
  const provider = raw as SocialProvider;
  return providers[PROVIDER_KEY[provider]] ? provider : null;
};

export const desktopAuthLink = (token: string, state: string): string =>
  `gamecrate://auth?${new URLSearchParams({ token, state })}`;

/** Чего-то нет или формат кривой — `null`. */
export const fromHash = (
  hash: string,
): { token: string; state: string } | null => {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token");
  const state = validState(params.get("state"));
  return token !== null && TOKEN.test(token) && state !== null
    ? { token, state }
    : null;
};
