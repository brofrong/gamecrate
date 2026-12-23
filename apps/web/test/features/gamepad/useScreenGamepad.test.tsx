import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import {
  defaultLayout,
  setOff,
  setOpacity,
} from "../../../src/features/gamepad/layout";
import type { GameKey } from "../../../src/features/gamepad/storage";
import { useScreenGamepad } from "../../../src/features/gamepad/useScreenGamepad";
import { type Device, fakeFrame, foreignFrame, setDevice } from "./helpers";

beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  localStorage.clear();
});

const start = (
  device: Device,
  options: {
    gameKey?: GameKey;
    enabled?: boolean;
    mouseAllowed?: boolean;
  } = {},
  orientation = "landscape",
) => {
  const screen = setDevice(device, orientation);
  const frame = fakeFrame();
  const hook = renderHook(
    (props: { gameKey: GameKey; enabled: boolean; mouseAllowed: boolean }) =>
      useScreenGamepad(props),
    {
      initialProps: {
        gameKey: 620,
        enabled: true,
        mouseAllowed: true,
        ...options,
      },
    },
  );
  act(() => hook.result.current.attachFrame(frame.frame));
  return { ...hook, screen, frame, now: () => hook.result.current };
};

const poll = () => act(() => jest.advanceTimersByTime(300));

describe("видимость экранного геймпада", () => {
  it("телефон — виден сразу и подключён к игре", () => {
    const t = start("phone");
    expect(t.now()).toMatchObject({ available: true, visible: true });
    expect(t.frame.virtual()?.id).toBe("GameCrate Screen Gamepad");
  });

  it("ноутбук с сенсорным экраном — скрыт; показали — запомнили", () => {
    const t = start("touchLaptop");
    expect(t.now()).toMatchObject({ available: true, visible: false });
    expect(t.frame.virtual()).toBeNull();
    act(() => t.now().toggle());
    expect(t.now().visible).toBe(true);
    expect(t.frame.virtual()).not.toBeNull();
    t.unmount();
    expect(start("touchLaptop").now().visible).toBe(true);
  });

  it("без сенсорного экрана ничего не подменяем", () => {
    const t = start("desktop");
    expect(t.now()).toMatchObject({ available: false, visible: false });
    expect(Object.hasOwn(t.frame.win.navigator, "getGamepads")).toBe(false);
  });

  it("под загрузкой не виден", () => {
    const t = start("phone", { enabled: false });
    expect(t.now()).toMatchObject({ available: false, visible: false });
    t.rerender({ gameKey: 620, enabled: true, mouseAllowed: true });
    expect(t.now().visible).toBe(true);
  });

  it("скрыли — плашка про мышь, кнопки отпущены, геймпад остаётся подключён", () => {
    const t = start("phone");
    act(() => t.now().pad.press(0));
    act(() => t.now().toggle());
    expect(t.now().visible).toBe(false);
    expect(t.now().notice).toBe("Касания теперь работают как мышь");
    expect(t.frame.virtual()?.buttons[0]?.pressed).toBe(false);
    act(() => jest.advanceTimersByTime(3_000));
    expect(t.now().notice).toBeNull();
  });

  it("гость без мыши — «Экранный геймпад скрыт»", () => {
    const t = start("phone", { gameKey: "guest", mouseAllowed: false });
    act(() => t.now().toggle());
    expect(t.now().notice).toBe("Экранный геймпад скрыт");
  });

  it("обычный геймпад в деле — экранный прячется, показать можно, выбор не пишем", () => {
    const t = start("phone");
    t.frame.pressReal();
    poll();
    expect(t.now().visible).toBe(false);
    expect(t.now().notice).toBe("Геймпад подключён — экранные кнопки скрыты");
    act(() => t.now().toggle());
    expect(t.now().visible).toBe(true);
    act(() => t.now().toggle());
    expect(t.now().visible).toBe(false);
    t.frame.unplugReal();
    poll();
    expect(t.now().visible).toBe(true);
    expect(localStorage.getItem("cg.gamepad.v1")).toBeNull();
  });

  it("вертикально — не виден, хотя включён; поворот выходит из настройки", () => {
    const t = start("phone", {}, "portrait");
    expect(t.now()).toMatchObject({ on: true, visible: false });
    act(() => t.now().edit());
    expect(t.now().editing).toBe(false);
    act(() => t.screen.rotate("landscape"));
    expect(t.now().visible).toBe(true);
    act(() => t.now().edit());
    expect(t.now()).toMatchObject({ editing: true, visible: false });
    act(() => t.screen.rotate("portrait"));
    expect(t.now().editing).toBe(false);
  });

  it("вкладка ушла — всё отпущено", () => {
    const t = start("phone");
    act(() => {
      t.now().pad.press(0);
      t.now().pad.stick("left", 1, 0);
    });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    try {
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
    expect(t.frame.virtual()?.axes[0]).toBe(0);
    expect(t.frame.virtual()?.buttons[0]?.pressed).toBe(false);
  });

  it("нажатие уходит в Selkies сразу, не дожидаясь его таймера", () => {
    const t = start("phone");
    const seen: Array<boolean | undefined> = [];
    Object.assign(t.frame.win, {
      webrtcInput: {
        gamepadManager: {
          _poll: () => seen.push(t.frame.virtual()?.buttons[0]?.pressed),
        },
      },
    });
    act(() => t.now().pad.press(0));
    expect(seen).toEqual([true]);
    act(() => t.now().toggle());
    expect(seen.at(-1)).toBe(false);
  });

  it("окно потеряло фокус — всё отпущено; фокус в iframe не считается", () => {
    const t = start("phone");
    const pressed = () => t.frame.virtual()?.buttons[0]?.pressed;
    const hasFocus = document.hasFocus;
    try {
      act(() => t.now().pad.press(0));
      document.hasFocus = () => true;
      act(() => void window.dispatchEvent(new Event("blur")));
      expect(pressed()).toBe(true);
      document.hasFocus = () => false;
      act(() => void window.dispatchEvent(new Event("blur")));
      expect(pressed()).toBe(false);
    } finally {
      document.hasFocus = hasFocus;
    }
  });

  it("iframe перезагрузился без сети — страница жива, со следующей загрузкой геймпад вернулся", () => {
    const t = start("phone");
    expect(() => act(() => t.now().attachFrame(foreignFrame()))).not.toThrow();
    expect(t.now().visible).toBe(true);
    expect(() => act(() => t.now().pad.press(0))).not.toThrow();
    const next = fakeFrame();
    act(() => t.now().attachFrame(next.frame));
    expect(next.virtual()?.id).toBe("GameCrate Screen Gamepad");
  });

  it("новый документ iframe — геймпад подключаем снова, кнопки отпущены", () => {
    const t = start("phone");
    act(() => t.now().pad.press(0));
    const next = fakeFrame();
    act(() => t.now().attachFrame(next.frame));
    expect(next.virtual()?.buttons[0]?.pressed).toBe(false);
    expect(t.frame.virtual()).toBeNull();
  });
});

describe("раскладка в хуке", () => {
  it("правка на «Эта игра» не трогает общую, сброс удаляет свою", () => {
    const t = start("phone");
    act(() => t.now().edit());
    expect(t.now().scope).toBe("all");
    act(() => t.now().change(setOpacity(defaultLayout, 50)));
    act(() => t.now().setScope("game"));
    expect(t.now().layout.opacity).toBe(50);
    expect(t.now().own).toBe(false);
    act(() => t.now().change(setOff(t.now().layout, "L3", true)));
    expect(t.now()).toMatchObject({ own: true });
    act(() => t.now().setScope("all"));
    expect(t.now().layout.controls.L3.off).toBe(false);
    act(() => t.now().done());
    expect(t.now().layout.controls.L3.off).toBe(true);
    act(() => t.now().edit());
    expect(t.now().scope).toBe("game");
    act(() => t.now().reset());
    expect(t.now()).toMatchObject({ own: false });
    expect(t.now().layout.opacity).toBe(50);
    act(() => t.now().setScope("all"));
    act(() => t.now().reset());
    expect(t.now().layout).toEqual(defaultLayout);
  });

  it("«Готово» включает скрытый геймпад", () => {
    const t = start("touchLaptop");
    act(() => t.now().edit());
    act(() => t.now().done());
    expect(t.now().visible).toBe(true);
  });

  it("сменилась игра в том же плеере — её раскладка и выбор", () => {
    const t = start("phone");
    act(() => t.now().toggle());
    act(() => t.now().edit());
    act(() => t.now().setScope("game"));
    act(() => t.now().change(setOpacity(defaultLayout, 30)));
    t.rerender({ gameKey: 730, enabled: true, mouseAllowed: true });
    expect(t.now()).toMatchObject({ editing: false, visible: true });
    expect(t.now().layout.opacity).toBe(70);
  });
});
