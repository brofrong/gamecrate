// Selkies опрашивает геймпады по таймеру (16 мс в 2.0) и событий не ждёт: касание короче
// опроса он бы не увидел, поэтому нажатие живёт не меньше `MIN_PRESS_MS`.

export const MIN_PRESS_MS = 40;

/** Последнее место, которое читает Selkies: первые остаются обычным геймпадам. */
export const VIRTUAL_PAD_INDEX = 3;

const BUTTONS = 17;

type ButtonState = { pressed: boolean; touched: boolean; value: number };

export type VirtualPad = {
  readonly gamepad: Gamepad;
  press(button: number): void;
  release(button: number): void;
  /** `x`, `y` от −1 до 1, вниз — плюс. */
  stick(side: "left" | "right", x: number, y: number): void;
  releaseAll(): void;
};

export function createVirtualPad(): VirtualPad {
  const buttons = Array.from(
    { length: BUTTONS },
    (): ButtonState => ({ pressed: false, touched: false, value: 0 }),
  );
  const axes = [0, 0, 0, 0];
  const pressedAt = new Map<number, number>();
  const pending = new Map<number, ReturnType<typeof setTimeout>>();
  const gamepad = {
    id: "GameCrate Screen Gamepad",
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
    },
    release(button) {
      cancelPending(button);
      const left =
        (pressedAt.get(button) ?? 0) + MIN_PRESS_MS - Date.now();
      if (left <= 0) {
        set(button, false);
        return;
      }
      pending.set(
        button,
        setTimeout(() => {
          pending.delete(button);
          set(button, false);
        }, left),
      );
    },
    stick(side, x, y) {
      const first = side === "left" ? 0 : 2;
      axes[first] = x;
      axes[first + 1] = y;
      gamepad.timestamp = performance.now();
    },
    releaseAll() {
      for (let button = 0; button < BUTTONS; button++) {
        cancelPending(button);
        set(button, false);
      }
      axes.fill(0);
    },
  };
}
