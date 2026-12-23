// Selkies слушает `TouchEvent` в своём документе; касание пустого места слой пересылает туда.
import { beforeEach, describe, expect, it } from "bun:test";
import { createTouchForwarder } from "../../../src/features/gamepad/touchForward";

type Sent = { type: string; x: number; y: number; active: number };

const setup = () => {
  const sent: Sent[] = [];
  const target = new EventTarget();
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
  const win = { Touch: FakeTouch, TouchEvent: FakeTouchEvent };
  const frame = {
    contentWindow: win as unknown,
    contentDocument: { elementFromPoint: () => target },
    getBoundingClientRect: () => ({ left: 10, top: 5 }),
  };
  const forward = createTouchForwarder(
    () => frame as unknown as HTMLIFrameElement,
  );
  return { sent, forward, frame };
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
});
