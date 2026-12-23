import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { attachFrameGamepads, type FrameGamepads } from "./frameGamepads";
import { defaultLayout, type Layout } from "./layout";
import { useMediaQuery } from "@/shared/lib/useMediaQuery";
import { ANY_TOUCH, LANDSCAPE, PRIMARY_TOUCH } from "./media";
import { type GameKey, gamepadStore } from "./storage";
import { createVirtualPad, type VirtualPad } from "./virtualPad";

/** Пока Selkies не увидел ни одного геймпада, он их не опрашивает — смотрим сами. */
const INSPECT_MS = 250;

const NOTICE_MS = 3_000;

/**
 * Без сети Selkies перезагружает свой документ, и в iframe оказывается страница ошибки браузера —
 * чужой origin, любое чтение бросает. Ждём следующего `load`.
 */
const attachOrNull = (
  ...args: Parameters<typeof attachFrameGamepads>
): FrameGamepads | null => {
  try {
    return attachFrameGamepads(...args);
  } catch {
    return null;
  }
};

export type LayoutScope = "all" | "game";

export type ScreenGamepadController = {
  /** Есть сенсорный экран и показан стрим. */
  readonly available: boolean;
  /** Включён; вертикально при этом всё равно не виден. */
  readonly on: boolean;
  readonly visible: boolean;
  readonly landscape: boolean;
  readonly editing: boolean;
  readonly notice: string | null;
  /** В настройке — та, что правим (`scope`), иначе действующая. */
  readonly layout: Layout;
  /** У игры есть своя раскладка. */
  readonly own: boolean;
  readonly scope: LayoutScope;
  readonly gameKey: GameKey;
  readonly pad: VirtualPad;
  toggle(): void;
  edit(): void;
  done(): void;
  setScope(scope: LayoutScope): void;
  change(next: Layout): void;
  reset(): void;
  /** Звать на каждый `load` iframe: у нового документа свой `navigator`. */
  attachFrame(frame: HTMLIFrameElement): void;
};

export function useScreenGamepad({
  gameKey,
  enabled,
  mouseAllowed = true,
}: {
  gameKey: GameKey;
  /** Стрим показан: не экран загрузки; у гостя — ещё и есть место игрока. */
  enabled: boolean;
  /** Касания без геймпада доходят до игры как мышь; у гостя — по его правам. */
  mouseAllowed?: boolean;
}): ScreenGamepadController {
  const touch = useMediaQuery(ANY_TOUCH);
  const primary = useMediaQuery(PRIMARY_TOUCH);
  const landscape = useMediaQuery(LANDSCAPE);
  const [pad] = useState(createVirtualPad);
  const [frame, setFrame] = useState<{ win: Window } | null>(null);
  const link = useRef<FrameGamepads | null>(null);
  const everShown = useRef(false);

  const [realActive, setRealActive] = useState(false);
  /** Показать экранный вместе с обычным; живёт до отключения обычного. */
  const [forced, setForced] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  // Хранилище — источник правды: читаем на каждый рендер, после своих правок рендер просим сами.
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const saved = {
    ...gamepadStore.layout(gameKey),
    common: gamepadStore.common(),
    choice: gamepadStore.choice(gameKey),
  };

  /** Ключ игры, которую настраиваем: сменилась игра — настройка закрыта. */
  const [editingKey, setEditingKey] = useState<GameKey | null>(null);
  const [scope, setScope] = useState<LayoutScope>("all");

  const available = touch && enabled;
  const on = realActive
    ? forced
    : saved.choice === null
      ? primary
      : saved.choice === "shown";
  const editing = available && landscape && editingKey === gameKey;
  const visible = available && on && landscape && !editing;

  const say = useCallback((text: string) => {
    setNotice(text);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    if (!touch || frame === null) return;
    const attached = attachOrNull(frame.win, pad.gamepad, (active) => {
      if (active && visibleRef.current)
        say("Геймпад подключён — экранные кнопки скрыты");
      setRealActive(active);
      setForced(false);
    });
    if (attached === null) return;
    link.current = attached;
    const stopListening = pad.listen(attached.flush);
    if (everShown.current) attached.announce();
    const poll = setInterval(() => attached.inspect(), INSPECT_MS);
    return () => {
      clearInterval(poll);
      // До отсоединения: пропавший геймпад Selkies забывает, не отпуская его кнопок.
      pad.releaseAll();
      stopListening();
      attached.detach();
      link.current = null;
      setRealActive(false);
      setForced(false);
    };
  }, [touch, frame, pad, say]);

  useEffect(() => {
    if (!visible) {
      pad.releaseAll();
      return;
    }
    // Дальше остаётся подключённым и скрытый: иначе игра встаёт на паузу «геймпад отключён».
    everShown.current = true;
    link.current?.announce();
    const onHidden = () => {
      if (document.visibilityState === "hidden") pad.releaseAll();
    };
    // Фокус в iframe — тоже наш: `hasFocus()` страницы при нём истинен.
    const onBlur = () => {
      if (!document.hasFocus()) pad.releaseAll();
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("blur", onBlur);
    };
  }, [visible, pad]);

  useEffect(() => {
    if (!landscape) setEditingKey(null);
  }, [landscape]);

  const setOn = (next: boolean) => {
    if (realActive) {
      setForced(next);
      return;
    }
    gamepadStore.setChoice(gameKey, next ? "shown" : "hidden");
    refresh();
  };

  const attachFrame = useCallback((next: HTMLIFrameElement) => {
    const win = next.contentWindow;
    setFrame(win === null ? null : { win });
  }, []);

  return {
    available,
    on,
    visible,
    landscape,
    editing,
    notice,
    layout: editing && scope === "all" ? saved.common : saved.layout,
    own: saved.own,
    scope,
    gameKey,
    pad,
    toggle() {
      setOn(!on);
      if (on)
        say(
          mouseAllowed
            ? "Касания теперь работают как мышь"
            : "Экранный геймпад скрыт",
        );
    },
    edit() {
      if (!landscape) return;
      setScope(saved.own ? "game" : "all");
      setEditingKey(gameKey);
    },
    done() {
      setEditingKey(null);
      if (!on) setOn(true);
    },
    setScope,
    change(next) {
      if (scope === "game" && gameKey !== "guest")
        gamepadStore.saveGame(gameKey, next);
      else gamepadStore.saveCommon(next);
      refresh();
    },
    reset() {
      if (scope === "game" && gameKey !== "guest")
        gamepadStore.dropGame(gameKey);
      else gamepadStore.saveCommon(defaultLayout);
      refresh();
    },
    attachFrame,
  };
}
