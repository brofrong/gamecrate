// Клавиатура в стриме (2026-12-07, Zen): игра загрузилась, мышь работает, клавиши — нет, пока
// не перезагрузишь страницу. Фокус остался на странице, и клик по игре его не вернул.
import { describe, expect, it, mock } from "bun:test";
import { focusStreamOnClick } from "../../../src/features/session/fullscreen";

/** iframe стрима: свой документ (события), окно с `focus` и страница с `activeElement`. */
const fakeFrame = () => {
  const doc = new EventTarget();
  const page = { activeElement: null as unknown };
  const frameEvents = new EventTarget();
  const frame = {
    contentDocument: doc,
    contentWindow: { focus: mock(() => {}) },
    ownerDocument: page,
    focus: mock(() => {
      page.activeElement = frame;
    }),
    addEventListener: frameEvents.addEventListener.bind(frameEvents),
    removeEventListener: frameEvents.removeEventListener.bind(frameEvents),
    dispatchEvent: frameEvents.dispatchEvent.bind(frameEvents),
  };
  return { frame, doc, page, el: frame as unknown as HTMLIFrameElement };
};

const press = (target: EventTarget) =>
  target.dispatchEvent(new Event("pointerdown"));

describe("focusStreamOnClick", () => {
  it("a click on the game gives it the keyboard when the page holds focus", () => {
    const { frame, doc, el } = fakeFrame();
    focusStreamOnClick(el);
    press(doc);
    expect(frame.focus).toHaveBeenCalledTimes(1);
    expect(frame.contentWindow.focus).toHaveBeenCalledTimes(1);
  });

  it("does not touch focus when the stream already has it", () => {
    const { frame, doc, page, el } = fakeFrame();
    page.activeElement = frame;
    focusStreamOnClick(el);
    press(doc);
    expect(frame.focus).not.toHaveBeenCalled();
    expect(frame.contentWindow.focus).not.toHaveBeenCalled();
  });

  it("re-subscribes to the new document after the iframe reloads", () => {
    const { frame, doc, el } = fakeFrame();
    focusStreamOnClick(el);
    const reloaded = new EventTarget();
    frame.contentDocument = reloaded;
    frame.dispatchEvent(new Event("load"));
    press(doc);
    expect(frame.focus).not.toHaveBeenCalled();
    press(reloaded);
    expect(frame.focus).toHaveBeenCalledTimes(1);
  });

  it("stop removes the listeners", () => {
    const { frame, doc, el } = fakeFrame();
    const stop = focusStreamOnClick(el);
    stop();
    press(doc);
    frame.dispatchEvent(new Event("load"));
    press(doc);
    expect(frame.focus).not.toHaveBeenCalled();
  });

  it("an inaccessible document is skipped", () => {
    const { frame, el } = fakeFrame();
    Object.defineProperty(frame, "contentDocument", {
      get() {
        throw new Error("cross-origin");
      },
    });
    expect(() => focusStreamOnClick(el)()).not.toThrow();
  });
});
