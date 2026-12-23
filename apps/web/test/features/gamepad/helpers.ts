/** Устройство для `matchMedia`; исходный возвращает `test/setup.ts`. */
export type Device = "phone" | "stylusPhone" | "touchLaptop" | "desktop";

const queries: Record<Device, ReadonlyArray<string>> = {
  phone: ["(pointer: coarse)", "(any-pointer: coarse)"],
  stylusPhone: [
    "(pointer: coarse)",
    "(any-pointer: coarse)",
    "(any-pointer: fine)",
  ],
  touchLaptop: ["(any-pointer: coarse)", "(any-pointer: fine)"],
  desktop: ["(any-pointer: fine)"],
};

export const setDevice = (device: Device, start = "landscape") => {
  let orientation = start;
  const listeners = new Set<() => void>();
  window.matchMedia = ((query: string) => ({
    get matches() {
      return (
        queries[device].includes(query) ||
        query === `(orientation: ${orientation})`
      );
    },
    media: query,
    addEventListener: (_: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      listeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
  return {
    rotate: (next: "landscape" | "portrait") => {
      orientation = next;
      for (const listener of listeners) listener();
    },
  };
};

/** Окно iframe Selkies: геймпады и события. */
export const fakeFrame = () => {
  const real = {
    axes: [0, 0, 0, 0],
    buttons: [{ pressed: false, value: 0 }],
  };
  let plugged = false;
  const navigator = Object.create({
    getGamepads: () => [plugged ? real : null, null, null, null],
  }) as Navigator;
  const win = Object.assign(new EventTarget(), { navigator, Event });
  const pads = () =>
    navigator.getGamepads() as unknown as ReadonlyArray<Gamepad | null>;
  return {
    win,
    frame: { contentWindow: win } as unknown as HTMLIFrameElement,
    pads,
    virtual: () => pads()[3] ?? null,
    pressReal: () => {
      plugged = true;
      real.buttons[0] = { pressed: true, value: 1 };
    },
    unplugReal: () => {
      plugged = false;
      real.buttons[0] = { pressed: false, value: 0 };
    },
  };
};

/** Окно чужого origin: страница ошибки браузера, когда iframe перезагрузился без сети. */
export const foreignFrame = () => {
  const win = new Proxy(
    {},
    {
      get: () => {
        throw new DOMException("Blocked a frame", "SecurityError");
      },
    },
  );
  return {
    contentWindow: win,
    contentDocument: null,
  } as unknown as HTMLIFrameElement;
};

export type SentTouch = { type: string; x: number; y: number; active: number };

/** Iframe, который принимает `TouchEvent`; `button` — кнопка Selkies под пальцем. */
export const fakeTouchFrame = () => {
  const sent: SentTouch[] = [];
  const under: { button: { click(): void } | null } = { button: null };
  const target = Object.assign(new EventTarget(), {
    closest: () => under.button,
  });
  for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"])
    target.addEventListener(type, (event) => {
      const touch = event as unknown as {
        changedTouches: Array<{ clientX: number; clientY: number }>;
        touches: unknown[];
      };
      sent.push({
        type,
        x: touch.changedTouches[0]?.clientX ?? -1,
        y: touch.changedTouches[0]?.clientY ?? -1,
        active: touch.touches.length,
      });
    });
  class FakeTouch {
    constructor(init: object) {
      Object.assign(this, init);
    }
  }
  class FakeTouchEvent extends Event {
    constructor(type: string, init: EventInit & Record<string, unknown>) {
      super(type, init);
      Object.assign(this, {
        changedTouches: init["changedTouches"],
        touches: init["touches"],
      });
    }
  }
  const frame = {
    contentWindow: { Touch: FakeTouch, TouchEvent: FakeTouchEvent } as unknown,
    contentDocument: { elementFromPoint: () => target },
    getBoundingClientRect: () => ({ left: 10, top: 5 }),
  };
  return { sent, frame, under };
};
