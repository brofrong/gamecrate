// Подстановка в окно iframe: Selkies зовёт `navigator.getGamepads()` этого окна.
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
  mock,
} from "bun:test";
import { attachFrameGamepads } from "../../../src/features/gamepad/frameGamepads";
import { createVirtualPad } from "../../../src/features/gamepad/virtualPad";

type FakePad = {
  index: number;
  connected: boolean;
  axes: number[];
  buttons: Array<{ pressed: boolean; value: number }>;
};

const realPad = (axes = [0, 0, 0, 0]): FakePad => ({
  index: 0,
  connected: true,
  axes,
  buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
});

const setup = () => {
  let pads: Array<FakePad | null> = [null, null, null, null];
  const original = () => pads;
  const navigator = Object.create({ getGamepads: original }) as {
    getGamepads: () => Array<unknown>;
  };
  const connected: unknown[] = [];
  const win = Object.assign(new EventTarget(), { navigator, Event });
  win.addEventListener("gamepadconnected", (event) =>
    connected.push((event as unknown as { gamepad: unknown }).gamepad),
  );
  const pad = createVirtualPad().gamepad;
  const onReal = mock((_active: boolean) => {});
  const link = attachFrameGamepads(win as unknown as Window, pad, onReal);
  return {
    win,
    pad,
    onReal,
    link,
    connected,
    original,
    list: () => win.navigator.getGamepads(),
    plug: (real: FakePad | null) => {
      pads = [real, null, null, null];
    },
  };
};

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

describe("подстановка геймпада в iframe", () => {
  it("до объявления список исходный, после — наш в месте 3 и событие", () => {
    const t = setup();
    t.plug(realPad([-1, 0, 0, 0]));
    expect(t.list()).toEqual([realPad([-1, 0, 0, 0]), null, null, null]);
    t.link.announce();
    expect(t.list()).toEqual([null, null, null, t.pad]);
    expect(t.connected).toEqual([t.pad]);
  });

  it("фантомный геймпад не «в деле»: в список не попадает", () => {
    const t = setup();
    t.link.announce();
    t.plug(realPad([-1, 0, 0, 1]));
    t.list();
    t.link.inspect();
    expect(t.list()[0]).toBeNull();
    expect(t.onReal).not.toHaveBeenCalled();
  });

  it("нажали кнопку обычного — он в списке вместе с нашим; пропал — сообщаем", () => {
    const t = setup();
    t.link.announce();
    const real = realPad();
    t.plug(real);
    t.link.inspect();
    real.buttons[0] = { pressed: true, value: 1 };
    t.link.inspect();
    expect(t.onReal.mock.calls).toEqual([[true]]);
    real.buttons[0] = { pressed: false, value: 0 };
    expect(t.list()).toEqual([real, null, null, t.pad]);
    t.plug(null);
    t.link.inspect();
    expect(t.onReal.mock.calls).toEqual([[true], [false]]);
  });

  it("сдвиг стика тоже «в деле»", () => {
    const t = setup();
    const real = realPad();
    t.plug(real);
    t.link.inspect();
    real.axes[1] = 0.8;
    t.link.inspect();
    expect(t.onReal).toHaveBeenCalledWith(true);
  });

  it("обычный отключили — Selkies освободил слот, наш объявляем снова", () => {
    const t = setup();
    t.link.announce();
    t.win.dispatchEvent(new Event("gamepaddisconnected"));
    expect(t.connected).toHaveLength(1);
    jest.advanceTimersByTime(0);
    expect(t.connected).toHaveLength(2);
  });

  it("detach возвращает исходный список и больше ничего не шлёт", () => {
    const t = setup();
    t.link.announce();
    t.link.detach();
    expect(t.win.navigator.getGamepads).toBe(t.original);
    t.win.dispatchEvent(new Event("gamepaddisconnected"));
    jest.advanceTimersByTime(10);
    expect(t.connected).toHaveLength(1);
  });

  it("окно без геймпадов (запрет политики) — наш работает", () => {
    const t = setup();
    t.link.detach();
    const blocked = Object.assign(new EventTarget(), {
      Event,
      navigator: {
        getGamepads: () => {
          throw new Error("blocked");
        },
      },
    });
    const link = attachFrameGamepads(
      blocked as unknown as Window,
      t.pad,
      t.onReal,
    );
    link.announce();
    expect(blocked.navigator.getGamepads() as unknown).toEqual([
      null,
      null,
      null,
      t.pad,
    ]);
  });

  it("flush опрашивает Selkies сразу; нет его внутренностей — молча", () => {
    const t = setup();
    expect(() => t.link.flush()).not.toThrow();
    const poll = mock(() => {});
    Object.assign(t.win, { webrtcInput: { gamepadManager: { _poll: poll } } });
    t.link.flush();
    expect(poll).toHaveBeenCalledTimes(1);
    Object.assign(t.win, { webrtcInput: { gamepadManager: null } });
    expect(() => t.link.flush()).not.toThrow();
  });
});
