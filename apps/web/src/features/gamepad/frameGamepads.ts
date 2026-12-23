// Selkies читает `navigator.getGamepads()` своего окна. Iframe того же origin, поэтому функцию
// подменяем снаружи — образ сессии менять не нужно.
import { VIRTUAL_PAD_INDEX } from "./virtualPad";

/** Сдвиг оси от первого увиденного положения: у фантомов оси стоят не в нуле, но не двигаются. */
const AXIS_MOVED = 0.3;

const SLOTS = VIRTUAL_PAD_INDEX + 1;

type SelkiesWindow = {
  readonly webrtcInput?: {
    readonly gamepadManager?: { readonly _poll?: () => void } | null;
  };
};

export type FrameGamepads = {
  /** Подключить экранный геймпад; повторный вызов ничего не делает. */
  announce(): void;
  /** Проверить обычные геймпады; зовёт и сама подмена на каждый опрос Selkies. */
  inspect(): void;
  /**
   * Дать Selkies прочитать геймпад сейчас. Его опрос — таймер, а Chrome после касания держит
   * таймеры страницы около 100 мс: на столько опаздывало бы каждое нажатие. `_poll` — внутренний
   * метод Selkies (есть в 2.0 и 2.3); пропадёт — останется таймер.
   */
  flush(): void;
  detach(): void;
};

/**
 * `onReal` — обычный геймпад «в деле»: на нём нажали кнопку или сдвинули стик. Одного подключения
 * мало: некоторые телефоны на Android показывают геймпад, которого нет.
 */
export function attachFrameGamepads(
  win: Window,
  pad: Gamepad,
  onReal: (active: boolean) => void,
): FrameGamepads {
  const target = win as Window & typeof globalThis;
  const original = target.navigator.getGamepads;
  const seen = new Map<number, ReadonlyArray<number>>();
  const active = new Set<number>();
  let announced = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const readReal = (): ReadonlyArray<Gamepad | null> => {
    try {
      return Array.from(original.call(target.navigator));
    } catch {
      // Permissions Policy запретила Gamepad API — обычных геймпадов нет.
      return [];
    }
  };

  const inspectPads = (pads: ReadonlyArray<Gamepad | null>) => {
    const before = active.size > 0;
    for (const index of seen.keys()) {
      if (pads[index]) continue;
      seen.delete(index);
      active.delete(index);
    }
    pads.forEach((real, index) => {
      if (real === null || real === undefined) return;
      const start = seen.get(index);
      if (start === undefined) seen.set(index, Array.from(real.axes));
      const used =
        real.buttons.some((button) => button.pressed) ||
        real.axes.some(
          (value, axis) =>
            Math.abs(value - (start?.[axis] ?? value)) > AXIS_MOVED,
        );
      if (used) active.add(index);
    });
    if (before !== active.size > 0) onReal(!before);
  };

  const substitute = (): Array<Gamepad | null> => {
    const pads = readReal();
    inspectPads(pads);
    if (!announced) return [...pads];
    return Array.from({ length: SLOTS }, (_, index) =>
      index === VIRTUAL_PAD_INDEX
        ? pad
        : active.has(index)
          ? (pads[index] ?? null)
          : null,
    );
  };

  const sendConnected = () => {
    try {
      const event = new target.Event("gamepadconnected");
      Object.defineProperty(event, "gamepad", { value: pad });
      target.dispatchEvent(event);
    } catch {
      // окно iframe выгружается/недоступно.
    }
  };

  // На отключение любого геймпада Selkies освобождает слот игрока целиком. Следующим тиком —
  // чтобы его обработчик успел раньше.
  const onDisconnected = () => {
    inspectPads(readReal());
    if (!announced) return;
    clearTimeout(timer);
    timer = setTimeout(sendConnected, 0);
  };

  // Свойство самого объекта: `delete` возвращает исходный метод прототипа.
  const inherited = !Object.hasOwn(target.navigator, "getGamepads");
  Object.defineProperty(target.navigator, "getGamepads", {
    configurable: true,
    writable: true,
    value: substitute,
  });
  target.addEventListener("gamepaddisconnected", onDisconnected);

  return {
    announce() {
      if (announced) return;
      announced = true;
      sendConnected();
    },
    inspect() {
      inspectPads(readReal());
    },
    flush() {
      try {
        const { webrtcInput } = target as unknown as SelkiesWindow;
        webrtcInput?.gamepadManager?._poll?.();
      } catch {
        // окно iframe выгружается/недоступно.
      }
    },
    detach() {
      clearTimeout(timer);
      announced = false;
      try {
        target.removeEventListener("gamepaddisconnected", onDisconnected);
        if (inherited) Reflect.deleteProperty(target.navigator, "getGamepads");
        else target.navigator.getGamepads = original;
      } catch {
        // окно iframe уже выгружено.
      }
    },
  };
}
