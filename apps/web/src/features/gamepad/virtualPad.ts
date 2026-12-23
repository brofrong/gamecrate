/** Игра читает геймпад раз в кадр: касание короче кадра она бы пропустила. */
export const MIN_PRESS_MS = 40;

/** Последнее место, которое читает Selkies: первые остаются обычным геймпадам. */
export const VIRTUAL_PAD_INDEX = 3;

const BUTTONS = 17;

const SCREEN_GAMEPAD_ID = "GameCrate Screen Gamepad";

export const isScreenGamepad = (pad: Gamepad): boolean =>
  pad.id === SCREEN_GAMEPAD_ID;

type ButtonState = { pressed: boolean; touched: boolean; value: number };

export type VirtualPad = {
  readonly gamepad: Gamepad;
  press(button: number): void;
  release(button: number): void;
  /** `x`, `y` от −1 до 1, вниз — плюс. */
  stick(side: "left" | "right", x: number, y: number): void;
  releaseAll(): void;
  /** Зовут после каждой перемены. */
  listen(listener: () => void): () => void;
};

export function createVirtualPad(): VirtualPad {
  const buttons = Array.from({ length: BUTTONS }, (): ButtonState => ({
    pressed: false,
    touched: false,
    value: 0,
  }));
  const axes = [0, 0, 0, 0];
  const listeners = new Set<() => void>();
  const pressedAt = new Map<number, number>();
  const pending = new Map<number, ReturnType<typeof setTimeout>>();
  const gamepad = {
    id: SCREEN_GAMEPAD_ID,
    index: VIRTUAL_PAD_INDEX,
    connected: true,
    mapping: "standard" as const,
    timestamp: 0,
    axes,
    buttons,
    vibrationActuator: null,
  };

  const set = (button: number, pressed: boolean) => {
    const state = buttons[button];
    if (state === undefined) return;
    state.pressed = pressed;
    state.touched = pressed;
    state.value = pressed ? 1 : 0;
    gamepad.timestamp = performance.now();
  };

  const changed = () => {
    for (const listener of listeners) listener();
  };

  const cancelPending = (button: number) => {
    clearTimeout(pending.get(button));
    pending.delete(button);
  };

  return {
    gamepad: gamepad as unknown as Gamepad,
    press(button) {
      cancelPending(button);
      pressedAt.set(button, Date.now());
      set(button, true);
      changed();
    },
    release(button) {
      cancelPending(button);
      const left = (pressedAt.get(button) ?? 0) + MIN_PRESS_MS - Date.now();
      if (left <= 0) {
        set(button, false);
        changed();
        return;
      }
      pending.set(
        button,
        setTimeout(() => {
          pending.delete(button);
          set(button, false);
          changed();
        }, left),
      );
    },
    stick(side, x, y) {
      const first = side === "left" ? 0 : 2;
      axes[first] = x;
      axes[first + 1] = y;
      gamepad.timestamp = performance.now();
      changed();
    },
    releaseAll() {
      for (let button = 0; button < BUTTONS; button++) {
        cancelPending(button);
        set(button, false);
      }
      axes.fill(0);
      changed();
    },
    listen(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
