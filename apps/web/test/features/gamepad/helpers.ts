/** Устройство для `matchMedia`; исходный возвращает `test/setup.ts`. */
export type Device = "phone" | "touchLaptop" | "desktop";

const queries: Record<Device, ReadonlyArray<string>> = {
  phone: ["(pointer: coarse)", "(any-pointer: coarse)"],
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
