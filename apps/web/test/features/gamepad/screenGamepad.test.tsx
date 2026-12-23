import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
  mock,
} from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useRef } from "react";
import {
  ScreenGamepad,
  type ScreenGamepadController,
  useScreenGamepad,
} from "../../../src/features/gamepad";
import type { GameKey } from "../../../src/features/gamepad/storage";
import { type Device, fakeFrame, fakeTouchFrame, setDevice } from "./helpers";

const stage = { width: 844, height: 390 };
const originalRect = Element.prototype.getBoundingClientRect;
const captured: number[] = [];
const originalCapture = Element.prototype.setPointerCapture;

beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers();
  // Все элементы — квадрат 100×100 в начале сцены, сцена — телефон.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const { width, height } =
      this.getAttribute("data-testid") === "gamepad-stage"
        ? stage
        : { width: 100, height: 100 };
    return new DOMRect(0, 0, width, height);
  };
  captured.length = 0;
  Element.prototype.setPointerCapture = (id) => void captured.push(id);
});
afterEach(() => {
  jest.useRealTimers();
  localStorage.clear();
  Element.prototype.getBoundingClientRect = originalRect;
  Element.prototype.setPointerCapture = originalCapture;
});

const start = (
  device: Device = "phone",
  gameKey: GameKey = 620,
  orientation = "landscape",
  onFullscreen?: () => void,
) => {
  const device_ = setDevice(device, orientation);
  const frame = fakeFrame();
  const game = fakeTouchFrame();
  let controller: ScreenGamepadController | null = null;
  const now = () => {
    if (controller === null) throw new Error("нет геймпада");
    return controller;
  };
  function Host() {
    const gamepad = useScreenGamepad({ gameKey, enabled: true });
    controller = gamepad;
    const frameRef = useRef(game.frame as unknown as HTMLIFrameElement);
    const { attachFrame } = gamepad;
    useEffect(() => attachFrame(frame.frame), [attachFrame]);
    return (
      <ScreenGamepad
        gamepad={gamepad}
        frameRef={frameRef}
        {...(onFullscreen !== undefined ? { onFullscreen } : {})}
      />
    );
  }
  render(<Host />);
  const buttons = () =>
    (frame.virtual()?.buttons ?? []).flatMap((b, i) => (b.pressed ? [i] : []));
  return {
    frame,
    game,
    now,
    buttons,
    axes: () => frame.virtual()?.axes,
    device_,
  };
};

const touch = (id: number, x = 50, y = 50) => ({
  pointerId: id,
  pointerType: "touch",
  clientX: x,
  clientY: y,
});
const control = (name: string) => screen.getByLabelText(name);

describe("кнопки экранного геймпада", () => {
  it("несколько пальцев: стик, курок и A вместе", () => {
    const t = start();
    fireEvent.pointerDown(control("Левый стик"), touch(1, 75, 50));
    fireEvent.pointerDown(control("RT"), touch(2));
    fireEvent.pointerDown(control("A"), touch(3));
    expect(t.axes()?.[0]).toBeCloseTo(0.5);
    expect(t.buttons()).toEqual([0, 7]);
    fireEvent.pointerUp(control("A"), touch(3));
    act(() => jest.advanceTimersByTime(40));
    expect(t.buttons()).toEqual([7]);
    fireEvent.pointerUp(control("Левый стик"), touch(1));
    expect(t.axes()).toEqual([0, 0, 0, 0]);
  });

  it("стик за краем — длина не больше 1; чужой палец его не двигает", () => {
    const t = start();
    const stick = control("Правый стик");
    fireEvent.pointerDown(stick, touch(1));
    fireEvent.pointerMove(stick, touch(1, 450, 350));
    const [, , x = 0, y = 0] = t.axes() ?? [];
    expect(Math.hypot(x, y)).toBeCloseTo(1);
    expect(x).toBeGreaterThan(y);
    fireEvent.pointerMove(stick, touch(2, 0, 0));
    expect(t.axes()?.[2]).toBeCloseTo(x);
    fireEvent.pointerCancel(stick, touch(1));
    expect(t.axes()).toEqual([0, 0, 0, 0]);
  });

  it("крестовина: диагональ — две кнопки, перевод пальца меняет их", () => {
    const t = start();
    const dpad = control("Крестовина");
    fireEvent.pointerDown(dpad, touch(1, 90, 10));
    expect(t.buttons()).toEqual([12, 15]);
    act(() => jest.advanceTimersByTime(50));
    fireEvent.pointerMove(dpad, touch(1, 10, 50));
    expect(t.buttons()).toEqual([14]);
    fireEvent.pointerUp(dpad, touch(1, 10, 50));
    act(() => jest.advanceTimersByTime(50));
    expect(t.buttons()).toEqual([]);
  });

  it("скрыли, пока палец держит стик — нейтраль, и палец больше не нажимает", () => {
    const t = start();
    const stick = control("Левый стик");
    fireEvent.pointerDown(stick, touch(1, 90, 50));
    act(() => t.now().toggle());
    expect(t.axes()).toEqual([0, 0, 0, 0]);
    fireEvent.pointerMove(stick, touch(1, 95, 50));
    expect(t.axes()).toEqual([0, 0, 0, 0]);
    expect(screen.queryByLabelText("Левый стик")).toBeNull();
  });

  it("захват потерян без pointerup — кнопка отпущена", () => {
    const t = start();
    fireEvent.pointerDown(control("A"), touch(4));
    expect(captured).toEqual([4]);
    fireEvent.lostPointerCapture(control("A"), touch(4));
    act(() => jest.advanceTimersByTime(40));
    expect(t.buttons()).toEqual([]);
  });

  it("касание не уводит фокус из игры", () => {
    start();
    // `false` — событие отменено.
    expect(fireEvent.pointerDown(control("A"), touch(1))).toBe(false);
    expect(
      fireEvent.pointerDown(
        screen.getByTestId("gamepad-touch-layer"),
        touch(2),
      ),
    ).toBe(false);
  });

  it("палец на пустом месте доходит до игры; отмена и скрытие его снимают", () => {
    const t = start();
    const layer = screen.getByTestId("gamepad-touch-layer");
    const types = () => t.game.sent.splice(0).map((s) => s.type);
    fireEvent.pointerDown(layer, touch(1));
    fireEvent.pointerMove(layer, touch(1, 60, 60));
    fireEvent.pointerUp(layer, touch(1, 60, 60));
    expect(captured).toEqual([1]);
    expect(types()).toEqual(["touchstart", "touchmove", "touchend"]);
    fireEvent.pointerDown(layer, touch(2));
    fireEvent.pointerCancel(layer, touch(2));
    expect(types()).toEqual(["touchstart", "touchcancel"]);
    fireEvent.pointerDown(layer, touch(3));
    act(() => t.now().toggle());
    expect(types()).toEqual(["touchstart", "touchcancel"]);
  });

  it("мышь над слоем — он пропускает её в игру, касание кнопки возвращает", () => {
    start();
    const layer = screen.getByTestId("gamepad-touch-layer");
    expect(layer.style.pointerEvents).toBe("auto");
    fireEvent.pointerMove(layer, { pointerId: 9, pointerType: "mouse" });
    expect(layer.style.pointerEvents).toBe("none");
    fireEvent.pointerDown(control("A"), touch(1));
    expect(layer.style.pointerEvents).toBe("auto");
  });
});

describe("настройка", () => {
  const open = (gameKey: GameKey = 620) => {
    const t = start("phone", gameKey);
    act(() => t.now().edit());
    return t;
  };

  it("палец двигает кнопку, в игру ничего не уходит, правка сохранена", () => {
    const t = open();
    fireEvent.pointerDown(control("A"), touch(1));
    fireEvent.pointerMove(control("A"), touch(1, 200, 100));
    expect(localStorage.getItem("cg.gamepad.v1")).toBeNull();
    fireEvent.pointerUp(control("A"), touch(1, 200, 100));
    expect(t.buttons()).toEqual([]);
    const a = t.now().layout.controls.A;
    expect(a).toMatchObject({ right: false, bottom: false });
    expect(a.x * 3.9).toBeCloseTo(200);
    expect(a.y * 3.9).toBeCloseTo(100);
    expect(localStorage.getItem("cg.gamepad.v1")).not.toBeNull();
  });

  it("тап по кнопке только выбирает её, места не меняет", () => {
    const t = open();
    const before = t.now().layout;
    fireEvent.pointerDown(control("A"), touch(1));
    fireEvent.pointerUp(control("A"), touch(1));
    expect(t.now().layout).toEqual(before);
    expect(
      screen.getByRole("button", { name: "Убрать" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("«Убрать» и «Вернуть», размер — у выбранной", () => {
    const t = open();
    const remove = screen.getByRole("button", { name: "Убрать" });
    expect(remove.hasAttribute("disabled")).toBe(true);
    fireEvent.pointerDown(control("L3"), touch(1));
    fireEvent.pointerUp(control("L3"), touch(1));
    fireEvent.keyDown(screen.getByRole("slider", { name: "Размер" }), {
      key: "ArrowRight",
    });
    expect(t.now().layout.controls.L3.scale).toBe(1.05);
    fireEvent.click(remove);
    expect(screen.queryByLabelText("L3")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Вернуть L3" }));
    expect(control("L3")).toBeTruthy();
  });

  it("видимость — у всех кнопок сразу", () => {
    const t = open();
    fireEvent.keyDown(screen.getByRole("slider", { name: "Видимость" }), {
      key: "ArrowLeft",
    });
    expect(t.now().layout.opacity).toBe(65);
  });

  it("своя раскладка игры: подпись на «Все игры», «Как у всех» удаляет", () => {
    const t = open();
    expect(screen.getByRole("button", { name: "Сбросить" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Эта игра" }));
    expect(
      screen
        .getByRole("button", { name: "Как у всех" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.pointerDown(control("B"), touch(1));
    fireEvent.pointerMove(control("B"), touch(1, 300, 100));
    fireEvent.pointerUp(control("B"), touch(1, 300, 100));
    expect(t.now().own).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Все игры" }));
    expect(screen.getByText("У этой игры своя раскладка")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Эта игра" }));
    fireEvent.click(screen.getByRole("button", { name: "Как у всех" }));
    expect(t.now().own).toBe(false);
  });

  it("у гостя нет выбора игры; «Готово» закрывает панель", () => {
    const t = open("guest");
    expect(screen.queryByRole("radio", { name: "Эта игра" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));
    expect(t.now().editing).toBe(false);
    expect(control("A")).toBeTruthy();
  });
});

describe("телефон стоит вертикально", () => {
  const hint = () => screen.queryByText(/Поверните телефон/);

  it("плашка на 6 секунд с кнопкой полного экрана", () => {
    const onFullscreen = mock(() => {});
    start("phone", 620, "portrait", onFullscreen);
    expect(screen.queryByLabelText("A")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "На весь экран" }));
    expect(onFullscreen).toHaveBeenCalledTimes(1);
    expect(hint()).not.toBeNull();
    act(() => jest.advanceTimersByTime(6_000));
    expect(hint()).toBeNull();
  });

  it("крестик закрывает; без полного экрана кнопки нет", () => {
    start("phone", 620, "portrait");
    expect(screen.queryByRole("button", { name: "На весь экран" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Скрыть подсказку" }));
    expect(hint()).toBeNull();
  });
});
