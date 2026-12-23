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

export function createTouchForwarder(
  frame: () => HTMLIFrameElement | null,
): TouchForwarder {
  /** Один палец за раз: два Selkies принял бы за прокрутку колесом. */
  let held: { target: EventTarget; last: TouchPoint } | null = null;

  const send = (type: string, target: EventTarget, point: TouchPoint) => {
    const element = frame();
    const win = element?.contentWindow as TouchWindow | null | undefined;
    if (element === null || !win?.Touch || !win.TouchEvent) return;
    const { left, top } = element.getBoundingClientRect();
    const touch = new win.Touch({
      identifier: point.pointerId,
      target,
      clientX: point.clientX - left,
      clientY: point.clientY - top,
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
  };

  const targetAt = (point: TouchPoint): EventTarget | null => {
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

  const finish = (type: string, point: TouchPoint) => {
    if (held === null) return;
    const { target } = held;
    held = null;
    send(type, target, point);
  };

  return {
    down(point) {
      if (held !== null) return;
      const target = targetAt(point);
      if (target === null) return;
      held = { target, last: point };
      send("touchstart", target, point);
    },
    move(point) {
      if (held?.last.pointerId !== point.pointerId) return;
      held.last = point;
      send("touchmove", held.target, point);
    },
    up(point) {
      if (held?.last.pointerId === point.pointerId) finish("touchend", point);
    },
    cancel() {
      if (held !== null) finish("touchcancel", held.last);
    },
  };
}
