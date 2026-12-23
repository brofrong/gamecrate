// Selkies слушает `TouchEvent` в своём документе; касание пустого места слой пересылает туда.
import { beforeEach, describe, expect, it, mock } from "bun:test";
import { createTouchForwarder } from "../../../src/features/gamepad/touchForward";
import { fakeTouchFrame, foreignFrame } from "./helpers";

const setup = () => {
  const fake = fakeTouchFrame();
  const forward = createTouchForwarder(
    () => fake.frame as unknown as HTMLIFrameElement,
  );
  return { ...fake, forward };
};

const at = (pointerId: number, clientX: number, clientY: number) => ({
  pointerId,
  clientX,
  clientY,
});

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

describe("касание пустого места", () => {
  it("уходит в игру в координатах iframe", () => {
    t.forward.down(at(1, 110, 55));
    t.forward.move(at(1, 120, 65));
    t.forward.up(at(1, 120, 65));
    expect(t.sent).toEqual([
      { type: "touchstart", x: 100, y: 50, active: 1 },
      { type: "touchmove", x: 110, y: 60, active: 1 },
      { type: "touchend", x: 110, y: 60, active: 0 },
    ]);
  });

  it("второй палец не считаем — Selkies принял бы его за прокрутку", () => {
    t.forward.down(at(1, 110, 55));
    t.forward.down(at(2, 300, 55));
    t.forward.move(at(2, 310, 55));
    t.forward.up(at(2, 310, 55));
    expect(t.sent.map((s) => s.type)).toEqual(["touchstart"]);
    t.forward.up(at(1, 110, 55));
    t.forward.down(at(3, 20, 20));
    expect(t.sent.map((s) => s.type)).toEqual([
      "touchstart",
      "touchend",
      "touchstart",
    ]);
  });

  it("cancel снимает палец в последней точке", () => {
    t.forward.down(at(1, 110, 55));
    t.forward.move(at(1, 210, 55));
    t.forward.cancel();
    t.forward.cancel();
    expect(t.sent.at(-1)).toEqual({
      type: "touchcancel",
      x: 200,
      y: 50,
      active: 0,
    });
    expect(t.sent).toHaveLength(3);
  });

  it("окно без TouchEvent или недоступное — молча ничего", () => {
    t.frame.contentWindow = {};
    t.forward.down(at(1, 110, 55));
    t.forward.up(at(1, 110, 55));
    Object.defineProperty(t.frame, "contentDocument", {
      get: () => {
        throw new Error("cross-origin");
      },
    });
    t.forward.down(at(1, 110, 55));
    expect(t.sent).toEqual([]);
  });

  it("iframe ушёл на чужой origin, пока палец на игре, — без ошибки", () => {
    t.forward.down(at(1, 110, 55));
    t.frame.contentWindow = foreignFrame().contentWindow;
    expect(() => t.forward.move(at(1, 120, 55))).not.toThrow();
    expect(() => t.forward.cancel()).not.toThrow();
  });

  // Браузер не дал включить видео со звуком — Selkies ждёт `click` по «Play Stream».
  it("кнопку Selkies нажимает: сам `click` из наших касаний не родится", () => {
    const button = { click: mock(() => {}) };
    t.under.button = button;
    t.forward.down(at(1, 110, 55));
    expect(button.click).not.toHaveBeenCalled();
    t.forward.up(at(1, 110, 55));
    expect(button.click).toHaveBeenCalledTimes(1);
    expect(t.sent).toEqual([]);
  });

  it("палец ушёл с кнопки Selkies или касание отменено — не нажимает", () => {
    const button = { click: mock(() => {}) };
    t.under.button = button;
    t.forward.down(at(1, 110, 55));
    t.under.button = null;
    t.forward.up(at(1, 300, 55));
    t.under.button = button;
    t.forward.down(at(2, 110, 55));
    t.forward.cancel();
    expect(button.click).not.toHaveBeenCalled();
    expect(t.sent).toEqual([]);
  });
});
