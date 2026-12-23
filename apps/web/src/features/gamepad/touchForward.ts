// Selkies понимает палец только как `TouchEvent` своего документа: тап — левый клик, удержание —
// правый, движение — перетаскивание. Слой накрывает iframe, поэтому касания шлём туда сами.

export type TouchPoint = {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
};

export type TouchForwarder = {
  down(point: TouchPoint): void;
  move(point: TouchPoint): void;
  up(point: TouchPoint): void;
  cancel(): void;
};

type TouchWindow = {
  readonly Touch?: typeof Touch;
  readonly TouchEvent?: typeof TouchEvent;
};

type Held = {
  readonly target: Element;
  /** Кнопка самого Selkies («Play Stream»): ждёт `click`, а из наших касаний он не родится. */
  readonly button: HTMLElement | null;
  last: TouchPoint;
};

export function createTouchForwarder(
  frame: () => HTMLIFrameElement | null,
): TouchForwarder {
  /** Один палец за раз: два Selkies принял бы за прокрутку колесом. */
  let held: Held | null = null;

  const send = (type: string, { target, button, last }: Held) => {
    if (button !== null) return;
    const element = frame();
    try {
      const win = element?.contentWindow as TouchWindow | null | undefined;
      if (element === null || !win?.Touch || !win.TouchEvent) return;
      const { left, top } = element.getBoundingClientRect();
      const touch = new win.Touch({
        identifier: last.pointerId,
        target,
        clientX: last.clientX - left,
        clientY: last.clientY - top,
      });
      const active = type === "touchstart" || type === "touchmove";
      target.dispatchEvent(
        new win.TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          changedTouches: [touch],
          touches: active ? [touch] : [],
          targetTouches: active ? [touch] : [],
        }),
      );
    } catch {
      // окно iframe выгружается/недоступно.
    }
  };

  const targetAt = (point: TouchPoint): Element | null => {
    const element = frame();
    if (element === null) return null;
    try {
      const { left, top } = element.getBoundingClientRect();
      return (
        element.contentDocument?.elementFromPoint(
          point.clientX - left,
          point.clientY - top,
        ) ?? null
      );
    } catch {
      // окно iframe выгружается/недоступно.
      return null;
    }
  };

  const buttonOf = (target: Element | null) =>
    target?.closest<HTMLElement>("button") ?? null;

  return {
    down(point) {
      if (held !== null) return;
      const target = targetAt(point);
      if (target === null) return;
      held = { target, button: buttonOf(target), last: point };
      send("touchstart", held);
    },
    move(point) {
      if (held?.last.pointerId !== point.pointerId) return;
      held.last = point;
      send("touchmove", held);
    },
    up(point) {
      if (held?.last.pointerId !== point.pointerId) return;
      const released = held;
      held = null;
      released.last = point;
      send("touchend", released);
      if (
        released.button !== null &&
        buttonOf(targetAt(point)) === released.button
      )
        released.button.click();
    },
    cancel() {
      if (held === null) return;
      const released = held;
      held = null;
      send("touchcancel", released);
    },
  };
}
