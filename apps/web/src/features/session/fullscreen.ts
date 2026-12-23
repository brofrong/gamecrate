// `requestFullscreen` — на `<main>`, а не на iframe: кнопки и статистика остаются поверх стрима.
// `keyboard.lock()` (Chrome/Edge) отдаёт Esc и системные сочетания игре, выход — удержанием Esc;
// без Keyboard Lock API (Safari, Firefox) — просто полный экран. После входа и закрытия меню фокус
// возвращаем в iframe, иначе клавиши остаются на странице. Мышь захватываем сразу при входе
// (решение владельца), отпущенную — кликом по игре.
//
// В десктоп-приложении полный экран нативный (окна): в WKWebView (macOS, Linux) Esc из HTML
// Fullscreen сразу выходит, а из нативного уходит в игру. На Windows (WebView2) — ещё
// `requestFullscreen` и `keyboard.lock()`, чтобы Win и Alt+Tab уходили в игру. Выход —
// удержанием Esc (`escHold`).
import { useEffect, useState } from "react";
import {
  desktopAppInfo,
  desktopEnterGameFullscreen,
  desktopExitGameFullscreen,
  isDesktop,
  onDesktopGameFullscreen,
} from "../../shared/lib/desktop";
import { primaryTouch } from "@/features/gamepad";

/** Keyboard Lock API — пока не в `lib.dom.d.ts`, поэтому локальное расширение `Navigator`. */
type KeyboardLockNavigator = Navigator & {
  readonly keyboard?: {
    readonly lock?: (keyCodes?: ReadonlyArray<string>) => Promise<void>;
    readonly unlock?: () => void;
  };
};

const keyboard = () => (navigator as KeyboardLockNavigator).keyboard;

/**
 * Есть Keyboard Lock API (Chrome, Edge, Яндекс Браузер): в полном экране Esc уходит в игру, а
 * выход — удержанием Esc. Без него (Safari, Firefox) Esc выходит сразу.
 */
export const keyboardLockSupported = (): boolean =>
  typeof keyboard()?.lock === "function";

/**
 * Сколько держать Esc до выхода из полного экрана с захваченными клавишами: `kHoldEscapeTime`
 * в Chromium (`chrome/browser/ui/exclusive_access/keyboard_lock_controller.cc`) — 1,5 с.
 */
export const ESC_HOLD_MS = 1_500;

/**
 * Esc в полном экране уходит в игру, а выход — удержанием: в приложении всегда (нативный полный
 * экран Esc не закрывает), в браузере — с Keyboard Lock API.
 */
export const escHoldExits = (): boolean =>
  isDesktop() || keyboardLockSupported();

/** Только для приложения: в браузере выход по удержанию делает сам Chrome. */
export function escHold(onHold: () => void): {
  readonly down: () => void;
  readonly up: () => void;
  readonly stop: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    down: () => {
      stop();
      timer = setTimeout(() => {
        timer = undefined;
        onHold();
      }, ESC_HOLD_MS);
    },
    up: stop,
    stop,
  };
}

const leavePageFullscreen = async (): Promise<void> => {
  if (document.fullscreenElement == null) return;
  try {
    await document.exitFullscreen();
  } catch {
    // уже вышли / документ выгружается.
  }
};

/** Страничный полный экран бывает и в приложении — на Windows. */
export async function exitGameFullscreen(): Promise<void> {
  await leavePageFullscreen();
  await desktopExitGameFullscreen();
}

/**
 * Windows: полный экран страницы и захват клавиш. Захват отказал — полный экран страницы
 * снимаем: остаётся нативный, как на macOS.
 */
const lockKeysInPageFullscreen = async (root: HTMLElement): Promise<void> => {
  try {
    await root.requestFullscreen();
  } catch {
    return;
  }
  try {
    await keyboard()?.lock?.();
  } catch {
    await leavePageFullscreen();
  }
};

const enterDesktopFullscreen = async (root: HTMLElement): Promise<void> => {
  const info = await desktopAppInfo();
  if (info?.os === "windows" && keyboardLockSupported()) {
    await lockKeysInPageFullscreen(root);
  }
  await desktopEnterGameFullscreen();
};

/** На iPhone браузер разворачивает только видео, а не страницу. */
export const canFullscreen = (): boolean =>
  isDesktop() || document.fullscreenEnabled === true;

/** `lock` пока нет в `lib.dom.d.ts`. */
type LockableOrientation = ScreenOrientation & {
  readonly lock?: (orientation: "landscape") => Promise<void>;
};

/**
 * Телефон в полном экране поворачивает картинку, даже если автоповорот выключен. Снимает поворот
 * сам браузер — при выходе. Отказ (нет поддержки, политика) — не ошибка.
 */
export function lockLandscape(): void {
  if (!primaryTouch()) return;
  try {
    (screen.orientation as LockableOrientation | undefined)
      ?.lock?.("landscape")
      .catch(() => {});
  } catch {
    // см. выше.
  }
}

/** Фокус нужен и iframe, и его окну, иначе клавиши остаются на странице. */
export function focusStream(frame: HTMLIFrameElement | null): void {
  if (frame === null) return;
  try {
    frame.focus();
    frame.contentWindow?.focus();
  } catch {
    // окно iframe выгружается/недоступно — фокус вернётся со следующим кликом по игре.
  }
}

/**
 * В Zen (Firefox) клик по стриму не переносит фокус в iframe: мышь работает, клавиши — нет.
 * Документ iframe того же origin; подписка переставляется на каждую его загрузку.
 */
export function focusStreamOnClick(frame: HTMLIFrameElement): () => void {
  let detachDocument = () => {};

  const attach = () => {
    detachDocument();
    detachDocument = () => {};
    let doc: Document | null;
    try {
      doc = frame.contentDocument;
    } catch {
      return;
    }
    if (doc === null) return;
    const target = doc;
    const onPointerDown = () => {
      if (frame.ownerDocument.activeElement !== frame) focusStream(frame);
    };
    target.addEventListener("pointerdown", onPointerDown, true);
    detachDocument = () =>
      target.removeEventListener("pointerdown", onPointerDown, true);
  };

  attach();
  frame.addEventListener("load", attach);
  return () => {
    frame.removeEventListener("load", attach);
    detachDocument();
  };
}

/**
 * Мышь захватываем до полного экрана, в том же жесте: Chrome тратит жест на
 * `requestFullscreen`, и захват после него получает отказ «нужен жест» (Яндекс Браузер
 * принимает любой порядок). Отказы захвата мыши и клавиш — не ошибка; отказ
 * `requestFullscreen` пробрасывается, мышь при этом отпускается.
 */
export async function enterFullscreen(
  root: HTMLElement,
  frame: HTMLIFrameElement | null,
  /** С экранным геймпадом мышь не нужна, а захваченной до его кнопок не дотянуться. */
  { lockMouse = true }: { readonly lockMouse?: boolean } = {},
): Promise<void> {
  focusStream(frame);
  if (frame !== null && lockMouse) lockPointer(frame);
  if (isDesktop()) {
    await enterDesktopFullscreen(root);
    focusStream(frame);
    return;
  }
  try {
    await root.requestFullscreen();
  } catch (error) {
    if (frame !== null) unlockPointer(frame);
    throw error;
  }
  lockLandscape();
  try {
    await keyboard()?.lock?.();
  } catch {
    // нет разрешения/не поддерживается — см. выше.
  }
  focusStream(frame);
}

/** Документ окна iframe Selkies с Pointer Lock API (у `Document` из `lib.dom.d.ts` он есть). */
type FrameDocument = Pick<
  Document,
  | "addEventListener"
  | "removeEventListener"
  | "pointerLockElement"
  | "exitPointerLock"
>;

/** `window.webrtcInput` окна iframe; `null`, пока Selkies не создал его вместе с элементом. */
export const selkiesInput = (
  frame: HTMLIFrameElement,
): { readonly element: Element; resetKeyboard?: unknown } | null => {
  const input = (
    frame.contentWindow as { webrtcInput?: { element?: unknown } } | null
  )?.webrtcInput;
  return typeof input?.element === "object" && input.element !== null
    ? (input as { element: Element })
    : null;
};

/** Отказ браузера (нет жеста, окно не в фокусе) — не ошибка: останется обычный курсор. */
export function lockPointer(frame: HTMLIFrameElement): void {
  try {
    if (frame.contentDocument?.pointerLockElement != null) return;
    const element = selkiesInput(frame)?.element;
    if (element === undefined) return;
    Promise.resolve(element.requestPointerLock()).catch(() => {});
  } catch {
    // окно iframe выгружается/недоступно.
  }
}

export function unlockPointer(frame: HTMLIFrameElement): void {
  try {
    const doc = frame.contentDocument;
    if (doc?.pointerLockElement != null) doc.exitPointerLock();
  } catch {
    // окно iframe выгружается/недоступно.
  }
}

/**
 * С захваченной мышью Selkies шлёт движение (`m2`), а не положение курсора: без этого камера в
 * играх от первого лица не крутится, а после смены размера окна координаты сбиваются. Сам Selkies
 * захватывает мышь только в полном экране своего документа или по Ctrl+Shift+клику, а наш полный
 * экран — на `<main>`. Клик в документе iframe — жест, которого хватает для `requestPointerLock`.
 */
export function lockPointerOnClick(frame: HTMLIFrameElement): () => void {
  let detachDocument = () => {};

  const attach = () => {
    detachDocument();
    detachDocument = () => {};
    let doc: FrameDocument | null;
    try {
      doc = frame.contentDocument;
    } catch {
      return;
    }
    if (doc === null) return;
    const target = doc;
    const onMouseDown = (event: Event) => {
      if ((event as MouseEvent).button !== 0) return;
      lockPointer(frame);
    };
    target.addEventListener("mousedown", onMouseDown, true);
    detachDocument = () => {
      target.removeEventListener("mousedown", onMouseDown, true);
      if (target.pointerLockElement != null) target.exitPointerLock();
    };
  };

  attach();
  frame.addEventListener("load", attach);
  return () => {
    frame.removeEventListener("load", attach);
    detachDocument();
  };
}

/**
 * В приложении — по событию игрового полного экрана окна; выход из страничного полного экрана
 * во время игры (Windows) выводит и окно.
 */
export function useIsFullscreen(): boolean {
  const desktop = isDesktop();
  const [fullscreen, setFullscreen] = useState(
    () => !desktop && document.fullscreenElement != null,
  );

  useEffect(() => {
    if (desktop) {
      let game = false;
      const stopEvents = onDesktopGameFullscreen((on) => {
        game = on;
        setFullscreen(on);
        if (!on) {
          keyboard()?.unlock?.();
          void leavePageFullscreen();
        }
      });
      const onPageChange = () => {
        if (document.fullscreenElement != null || !game) return;
        keyboard()?.unlock?.();
        void desktopExitGameFullscreen();
      };
      document.addEventListener("fullscreenchange", onPageChange);
      return () => {
        stopEvents();
        document.removeEventListener("fullscreenchange", onPageChange);
      };
    }
    const onChange = () => {
      const now = document.fullscreenElement != null;
      setFullscreen(now);
      if (!now) keyboard()?.unlock?.();
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [desktop]);

  return fullscreen;
}

const isEscape = (event: Event): boolean => {
  const { code, key } = event as KeyboardEvent;
  return code === "Escape" || key === "Escape";
};

/**
 * Слушаем окно iframe, а не его документ: Selkies на `window` в фазе захвата делает
 * `stopPropagation` каждой клавише — до документа они не доходят. Документ страницы — на случай,
 * когда фокус ушёл на наши кнопки.
 */
export function watchEscape(
  frame: HTMLIFrameElement,
  handlers: { readonly onDown: () => void; readonly onUp: () => void },
): () => void {
  const onKeyDown = (event: Event) => {
    if (isEscape(event) && !(event as KeyboardEvent).repeat) handlers.onDown();
  };
  const onKeyUp = (event: Event) => {
    if (isEscape(event)) handlers.onUp();
  };
  const listen = (
    target: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  ) => {
    target.addEventListener("keydown", onKeyDown, true);
    target.addEventListener("keyup", onKeyUp, true);
    return () => {
      target.removeEventListener("keydown", onKeyDown, true);
      target.removeEventListener("keyup", onKeyUp, true);
    };
  };

  let detachFrame = () => {};
  const attach = () => {
    detachFrame();
    detachFrame = () => {};
    try {
      const win = frame.contentWindow;
      if (win !== null) detachFrame = listen(win);
    } catch {
      // окно iframe чужого origin или выгружается — следующая загрузка подпишет заново.
    }
  };

  attach();
  frame.addEventListener("load", attach);
  const detachPage = listen(document);
  return () => {
    frame.removeEventListener("load", attach);
    detachFrame();
    detachPage();
  };
}
