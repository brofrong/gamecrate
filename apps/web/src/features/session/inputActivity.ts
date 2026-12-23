// Для `inputAgeMs` в heartbeat. Геймпады опрашиваем и в окне iframe: свежие данные браузер
// отдаёт только окну с фокусом, а во время игры фокус в iframe.
// Часы монотонные (`performance.now()`): часам клиента сервер не доверяет.
import { useCallback, useEffect, useMemo, useRef } from "react";
import { isScreenGamepad } from "@/features/gamepad";

export const inputEvents = [
  "keydown",
  "pointermove",
  "pointerdown",
  "wheel",
] as const;

export const GAMEPAD_POLL_MS = 250;

/** Мёртвая зона стиков: дрожание ближе этого к прошлому положению — не ввод. */
export const GAMEPAD_DEAD_ZONE = 0.15;

/** Нажатие курка/кнопки меньше этого — не ввод (аналоговые кнопки тоже шумят). */
const BUTTON_DEAD_ZONE = 0.1;

/** Состояние одного геймпада; `null` — слота нет или геймпад отключён. */
export type PadSnapshot = {
  readonly axes: ReadonlyArray<number>;
  readonly buttons: ReadonlyArray<number>;
} | null;

export const snapshotGamepads = (
  pads: ReadonlyArray<Gamepad | null>,
): ReadonlyArray<PadSnapshot> =>
  pads.map((pad) =>
    pad === null
      ? null
      : {
          axes: Array.from(pad.axes),
          buttons: Array.from(pad.buttons, (button) =>
            button.pressed ? Math.max(button.value, 1) : button.value,
          ),
        },
  );

const moved = (
  before: ReadonlyArray<number>,
  after: ReadonlyArray<number>,
  deadZone: number,
) =>
  after.some((value, i) => Math.abs(value - (before[i] ?? value)) > deadZone);

/** Подключение и отключение геймпада вводом не считаются. */
export const gamepadsChanged = (
  before: ReadonlyArray<PadSnapshot>,
  after: ReadonlyArray<PadSnapshot>,
  deadZone: number = GAMEPAD_DEAD_ZONE,
): boolean =>
  after.some((pad, i) => {
    const prev = before[i];
    if (pad == null || prev == null) return false;
    return (
      moved(prev.axes, pad.axes, deadZone) ||
      moved(prev.buttons, pad.buttons, BUTTON_DEAD_ZONE)
    );
  });

export function listenForInput(target: Document, onInput: () => void) {
  const options = { capture: true, passive: true } as const;
  for (const type of inputEvents) {
    target.addEventListener(type, onInput, options);
  }
  return () => {
    for (const type of inputEvents) {
      target.removeEventListener(type, onInput, options);
    }
  };
}

export type GamepadWindow = {
  readonly navigator: Pick<Navigator, "getGamepads">;
};

const readGamepads = (
  win: GamepadWindow,
): ReadonlyArray<Gamepad | null> | undefined => {
  try {
    return win.navigator.getGamepads?.() ?? [];
  } catch {
    // Чужой origin у iframe (доступ к navigator бросает) или Permissions Policy
    // запретила Gamepad API — у этого окна геймпадов просто нет.
    return undefined;
  }
};

/** Нажали кнопку настоящего геймпада; зажатая с самого начала не считается. */
const realPadPressed = (
  pads: ReadonlyArray<Gamepad | null>,
  before: ReadonlyArray<PadSnapshot>,
  after: ReadonlyArray<PadSnapshot>,
): boolean =>
  pads.some((pad, i) => {
    const prev = before[i];
    if (pad == null || prev == null || isScreenGamepad(pad)) return false;
    return (after[i]?.buttons ?? []).some(
      (value, button) => value >= 1 && (prev.buttons[button] ?? 1) < 1,
    );
  });

/**
 * Первый опрос окна (например, после перезагрузки iframe) только запоминает положение.
 * `onPadPress` — нажали кнопку настоящего геймпада.
 */
export function createGamepadWatcher(
  onInput: () => void,
  onPadPress: () => void = () => {},
) {
  const baselines = new Map<GamepadWindow, ReadonlyArray<PadSnapshot>>();
  return {
    poll(windows: ReadonlyArray<GamepadWindow | null | undefined>) {
      let input = false;
      let pressed = false;
      const seen = new Set<GamepadWindow>();
      for (const win of windows) {
        if (win == null) continue;
        seen.add(win);
        const pads = readGamepads(win);
        if (pads === undefined) continue;
        const next = snapshotGamepads(pads);
        const baseline = baselines.get(win);
        if (baseline === undefined) {
          baselines.set(win, next);
        } else if (gamepadsChanged(baseline, next)) {
          input = true;
          pressed ||= realPadPressed(pads, baseline, next);
          baselines.set(win, next);
        } else {
          // Сравниваем с положением при последнем засчитанном вводе, а не с прошлым
          // опросом: иначе медленный наклон стика (меньше мёртвой зоны за 250 мс) не
          // засчитался бы никогда.
          baselines.set(
            win,
            next.map((pad, i) => (pad === null ? null : (baseline[i] ?? pad))),
          );
        }
      }
      for (const win of baselines.keys()) {
        if (!seen.has(win)) baselines.delete(win);
      }
      if (input) onInput();
      if (pressed) onPadPress();
    },
  };
}

export type InputActivity = {
  /** Мс с последнего ввода (до первого ввода — с открытия страницы сессии). */
  readonly ageMs: () => number;
  /** Отметить ввод сейчас (например, «Я здесь»). */
  readonly touch: () => void;
  /** Вызывать на каждый `load` iframe. */
  readonly attachFrame: (frame: HTMLIFrameElement) => void;
};

export function useInputActivity({
  onGamepad,
}: {
  /** Нажали кнопку настоящего геймпада. */
  onGamepad?: () => void;
} = {}): InputActivity {
  const onGamepadRef = useRef(onGamepad);
  onGamepadRef.current = onGamepad;
  const lastInput = useRef(performance.now());
  const detachFrame = useRef<(() => void) | undefined>(undefined);
  const frameWindow = useRef<GamepadWindow | null>(null);

  const touch = useCallback(() => {
    lastInput.current = performance.now();
  }, []);

  useEffect(() => {
    const detach = listenForInput(document, touch);
    const watcher = createGamepadWatcher(touch, () => onGamepadRef.current?.());
    const pollGamepads = () => watcher.poll([window, frameWindow.current]);
    pollGamepads();
    const poll = setInterval(pollGamepads, GAMEPAD_POLL_MS);
    return () => {
      detach();
      clearInterval(poll);
      detachFrame.current?.();
      detachFrame.current = undefined;
      frameWindow.current = null;
    };
  }, [touch]);

  const attachFrame = useCallback(
    (frame: HTMLIFrameElement) => {
      detachFrame.current?.();
      detachFrame.current = undefined;
      frameWindow.current = frame.contentWindow;
      try {
        const doc = frame.contentDocument;
        if (doc) detachFrame.current = listenForInput(doc, touch);
      } catch {
        // Чужой origin (например, ошибка прокси отдала другую страницу) — без него.
      }
    },
    [touch],
  );

  return useMemo(
    () => ({
      ageMs: () =>
        Math.max(0, Math.round(performance.now() - lastInput.current)),
      touch,
      attachFrame,
    }),
    [touch, attachFrame],
  );
}
