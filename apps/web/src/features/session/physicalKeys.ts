// Решение владельца: клавиши по физическому месту. Selkies шлёт символ (`KeyboardEvent.key`),
// а не место: на русской раскладке A — «ф», на сервере (us) кириллицы нет, Selkies вешает её на
// запасной код клавиши, и игра не узнаёт WASD. Поэтому в окне iframe подменяем геттер `key` на
// символ того же места в us. Selkies читает только `key` в `keydown`/`keyup` (проверено по
// `selkies-core.js`). `localLayout` выключает.

/** Символы мест основного блока на английской раскладке: [без Shift, с Shift]. */
const usKeys: Record<string, readonly [string, string]> = {
  Backquote: ["`", "~"],
  Digit1: ["1", "!"],
  Digit2: ["2", "@"],
  Digit3: ["3", "#"],
  Digit4: ["4", "$"],
  Digit5: ["5", "%"],
  Digit6: ["6", "^"],
  Digit7: ["7", "&"],
  Digit8: ["8", "*"],
  Digit9: ["9", "("],
  Digit0: ["0", ")"],
  Minus: ["-", "_"],
  Equal: ["=", "+"],
  BracketLeft: ["[", "{"],
  BracketRight: ["]", "}"],
  Backslash: ["\\", "|"],
  IntlBackslash: ["\\", "|"],
  Semicolon: [";", ":"],
  Quote: ["'", '"'],
  Comma: [",", "<"],
  Period: [".", ">"],
  Slash: ["/", "?"],
};
for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ")
  usKeys[`Key${letter}`] = [letter.toLowerCase(), letter];

/**
 * Не трогает всё, что не символ основного блока: Shift, стрелки, F1, Enter, цифровой блок.
 * `Dead` (мёртвые клавиши) тоже меняется на символ места.
 */
export function physicalKey(
  code: string,
  key: string,
  shift: boolean,
  capsLock: boolean,
): string {
  const us = usKeys[code];
  if (us === undefined) return key;
  if (key !== "Dead" && [...key].length !== 1) return key;
  const letter = code.startsWith("Key");
  return us[(letter ? shift !== capsLock : shift) ? 1 : 0];
}

/** У каждого окна свой прототип `KeyboardEvent`. */
type FrameWindow = { KeyboardEvent?: { prototype: KeyboardEvent } };

/**
 * `enabled()` читается на каждое нажатие — переключатель меню действует сразу. Вызывать на
 * каждую загрузку iframe: новое окно — новый прототип. «Стоп» возвращает исходный геттер.
 */
export function physicalKeysInFrame(
  frame: HTMLIFrameElement,
  enabled: () => boolean,
): () => void {
  let restore = () => {};

  const attach = () => {
    restore();
    restore = () => {};
    let proto: KeyboardEvent | undefined;
    try {
      proto = (frame.contentWindow as FrameWindow | null)?.KeyboardEvent
        ?.prototype;
    } catch {
      return;
    }
    if (proto === undefined) return;
    const target = proto;
    const original = Object.getOwnPropertyDescriptor(target, "key");
    const get = original?.get;
    if (original === undefined || get === undefined) return;
    Object.defineProperty(target, "key", {
      ...original,
      get(this: KeyboardEvent) {
        const key = get.call(this) as string;
        if (!enabled()) return key;
        return physicalKey(
          this.code,
          key,
          this.shiftKey,
          this.getModifierState?.("CapsLock") ?? false,
        );
      },
    });
    restore = () => {
      try {
        Object.defineProperty(target, "key", original);
      } catch {
        // окно уже выгружено — его прототип никому не нужен.
      }
    };
  };

  attach();
  frame.addEventListener("load", attach);
  return () => {
    frame.removeEventListener("load", attach);
    restore();
  };
}
