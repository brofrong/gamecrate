import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { createVirtualPad } from "../../../src/features/gamepad/virtualPad";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

describe("виртуальный геймпад", () => {
  it("выглядит как стандартный: 17 кнопок, 4 оси, место 3", () => {
    const { gamepad } = createVirtualPad();
    expect(gamepad).toMatchObject({
      index: 3,
      connected: true,
      mapping: "standard",
      axes: [0, 0, 0, 0],
    });
    expect(gamepad.buttons).toHaveLength(17);
  });

  it("быстрое касание держится 40 мс — опрос его не пропустит", () => {
    const pad = createVirtualPad();
    pad.press(0);
    expect(pad.gamepad.buttons[0]).toMatchObject({ pressed: true, value: 1 });
    jest.advanceTimersByTime(10);
    pad.release(0);
    jest.advanceTimersByTime(29);
    expect(pad.gamepad.buttons[0]?.pressed).toBe(true);
    jest.advanceTimersByTime(1);
    expect(pad.gamepad.buttons[0]).toMatchObject({ pressed: false, value: 0 });
  });

  it("долгое нажатие отпускается сразу", () => {
    const pad = createVirtualPad();
    pad.press(7);
    jest.advanceTimersByTime(200);
    pad.release(7);
    expect(pad.gamepad.buttons[7]?.pressed).toBe(false);
  });

  it("повторное нажатие отменяет отложенное отпускание", () => {
    const pad = createVirtualPad();
    pad.press(0);
    pad.release(0);
    jest.advanceTimersByTime(20);
    pad.press(0);
    jest.advanceTimersByTime(100);
    expect(pad.gamepad.buttons[0]?.pressed).toBe(true);
  });

  it("стики и «отпустить всё»", () => {
    const pad = createVirtualPad();
    pad.stick("left", 0.5, -1);
    pad.stick("right", -0.2, 0.3);
    expect(pad.gamepad.axes).toEqual([0.5, -1, -0.2, 0.3]);
    pad.press(3);
    pad.releaseAll();
    expect(pad.gamepad.axes).toEqual([0, 0, 0, 0]);
    expect(pad.gamepad.buttons.some((b) => b.pressed)).toBe(false);
  });

  it("о каждой перемене сообщает сразу, об отложенном отпускании — когда случилось", () => {
    const pad = createVirtualPad();
    const seen: boolean[] = [];
    const stop = pad.listen(() =>
      seen.push(pad.gamepad.buttons[0]?.pressed ?? false),
    );
    pad.press(0);
    pad.release(0);
    expect(seen).toEqual([true]);
    jest.advanceTimersByTime(40);
    expect(seen).toEqual([true, false]);
    pad.stick("left", 1, 0);
    pad.releaseAll();
    expect(seen).toHaveLength(4);
    stop();
    pad.press(0);
    expect(seen).toHaveLength(4);
  });
});
