// «Мы в приложении» — по наличию `window.__TAURI_INTERNALS__`, не по User-Agent. `invoke`
// напрямую, без `@tauri-apps/api`: сайт не тянет зависимость Tauri. Ошибки моста
// проглатываются — приложение не должно ломать страницу игры.

type TauriInternals = {
  readonly invoke: (cmd: string, args?: Record<string, unknown>) => unknown;
};

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export type DesktopStatus =
  | { kind: "idle" }
  | {
      kind: "queued";
      position: number;
      total: number;
      etaMinutes: number | null;
    }
  | { kind: "starting" }
  | { kind: "playing" };

export type DesktopInfo = {
  version: string;
  os: "windows" | "macos" | "linux" | "android";
};

const bridge = (): TauriInternals | undefined =>
  typeof window === "undefined" ? undefined : window.__TAURI_INTERNALS__;

export const isDesktop = (): boolean => bridge() !== undefined;

/** В приложении лендинга нет, сразу библиотека. */
export const homePath = (): "/" | "/app" => (isDesktop() ? "/app" : "/");

/** Вызов команды: вне приложения — `undefined`, ошибки (в т.ч. синхронные) — тоже. */
const call = async (
  cmd: string,
  args?: Record<string, unknown>,
): Promise<unknown> => {
  const b = bridge();
  if (b === undefined) return undefined;
  try {
    return await b.invoke(cmd, args);
  } catch {
    return undefined;
  }
};

export const desktopNotify = async (
  title: string,
  body: string,
): Promise<void> => {
  await call("notify", { title, body });
};

export const desktopSetStatus = async (
  status: DesktopStatus,
): Promise<void> => {
  await call("set_status", { status });
};

export const desktopEnterGameFullscreen = async (): Promise<void> => {
  await call("enter_game_fullscreen");
};

export const desktopExitGameFullscreen = async (): Promise<void> => {
  await call("exit_game_fullscreen");
};

/**
 * Приходит и при полном экране средствами ОС (зелёная кнопка, Ctrl+Cmd+F); `detail` — boolean.
 * Шлёт Rust (`fullscreen::event_script`) через `eval`, а не событием Tauri, чтобы не расширять
 * права сайта.
 */
export const GAME_FULLSCREEN_EVENT = "gamecrate:game-fullscreen";

/** Подписка на [GAME_FULLSCREEN_EVENT]; событие с не-boolean `detail` пропускается. */
export const onDesktopGameFullscreen = (
  listener: (on: boolean) => void,
): (() => void) => {
  const onEvent = (event: Event) => {
    const { detail } = event as CustomEvent<unknown>;
    if (typeof detail === "boolean") listener(detail);
  };
  window.addEventListener(GAME_FULLSCREEN_EVENT, onEvent);
  return () => window.removeEventListener(GAME_FULLSCREEN_EVENT, onEvent);
};

/** `false` — вне приложения или отказ (например, не https). Не бросает. */
export const desktopOpenExternal = async (url: string): Promise<boolean> => {
  const b = bridge();
  if (b === undefined) return false;
  try {
    await b.invoke("open_external", { url });
    return true;
  } catch {
    return false;
  }
};

const isOs = (v: unknown): v is DesktopInfo["os"] =>
  v === "windows" || v === "macos" || v === "linux" || v === "android";

/** Версия оболочки и ОС; `null` вне приложения, при ошибке или неожиданном ответе. */
export const desktopAppInfo = async (): Promise<DesktopInfo | null> => {
  const raw = await call("app_info");
  if (typeof raw !== "object" || raw === null) return null;
  const { version, os } = raw as Record<string, unknown>;
  if (typeof version !== "string" || !isOs(os)) return null;
  return { version, os };
};
