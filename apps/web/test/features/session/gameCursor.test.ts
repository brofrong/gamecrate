// Курсор игры виден — мышь отпущена и курсор рисует браузер; спрятан — мышь захвачена.
import { afterEach, describe, expect, it, mock } from "bun:test";
import { followGameCursor } from "../../../src/features/session/gameCursor";

/** Окно iframe Selkies. Захват, как в браузере, срабатывает не сразу, а по `settle`. */
const fakeStream = (cursor: string) => {
  const element = document.createElement("div");
  element.style.setProperty("cursor", cursor, "important");
  const win: Record<string, unknown> = {};
  const doc = new EventTarget() as EventTarget & {
    pointerLockElement: Element | null;
    exitPointerLock: () => void;
  };
  doc.pointerLockElement = null;
  let next: Element | null | undefined;
  const requestPointerLock = mock(async () => {
    next = element;
  });
  element.requestPointerLock = requestPointerLock;
  const exitPointerLock = mock(() => {
    next = null;
  });
  doc.exitPointerLock = exitPointerLock;
  const releasedKeys = mock(() => {});
  // Как в Selkies: метод прототипа, зовётся из его обработчика `pointerlockchange`.
  class SelkiesInput {
    element = element;
    resetKeyboard() {
      releasedKeys();
    }
  }
  const input = new SelkiesInput();
  win["webrtcInput"] = input;
  const settle = () => {
    if (next === undefined) return;
    doc.pointerLockElement = next;
    next = undefined;
    // Событие не всплывает: приходит только документу.
    doc.dispatchEvent(new Event("pointerlockchange"));
  };
  /** Selkies подписался позже нас: сброс клавиш идёт после нашего обработчика. */
  const selkiesListens = () =>
    doc.addEventListener("pointerlockchange", () => {
      if (doc.pointerLockElement === null) input.resetKeyboard();
    });
  const setCursor = async (value: string) => {
    element.style.setProperty("cursor", value, "important");
    // Наблюдатель за `style` зовётся не синхронно.
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  return {
    win,
    doc,
    input,
    settle,
    selkiesListens,
    setCursor,
    requestPointerLock,
    exitPointerLock,
    releasedKeys,
  };
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

const ctrlShiftClick = (stream: { doc: EventTarget }) =>
  stream.doc.dispatchEvent(
    Object.assign(new Event("mousedown"), {
      button: 0,
      ctrlKey: true,
      shiftKey: true,
    }),
  );

type FakeStream = ReturnType<typeof fakeStream>;

const fakeFrame = (stream: FakeStream) => {
  const frame = new EventTarget();
  Object.assign(frame, {
    contentWindow: stream.win,
    contentDocument: stream.doc,
  });
  return frame as unknown as HTMLIFrameElement;
};

const arrow = 'url("data:image/png;base64,AA") 0 0, default';

let stop = () => {};
const follow = (stream: FakeStream) => {
  const frame = fakeFrame(stream);
  stop = followGameCursor(frame);
  return frame;
};
afterEach(() => {
  stop();
  stop = () => {};
});

describe("followGameCursor", () => {
  it("видимый курсор: захват, взятый при входе в полный экран, снимается", () => {
    const stream = fakeStream(arrow);
    void stream.requestPointerLock();
    stream.settle();
    follow(stream);
    stream.settle();
    expect(stream.doc.pointerLockElement).toBeNull();
  });

  it("захват одобрен уже после старта — при видимом курсоре тоже снимается", () => {
    const stream = fakeStream(arrow);
    void stream.requestPointerLock();
    follow(stream);
    expect(stream.exitPointerLock).not.toHaveBeenCalled();
    stream.settle();
    expect(stream.exitPointerLock).toHaveBeenCalledTimes(1);
  });

  it("игра спрятала курсор — захват, показала — отпускание", async () => {
    const stream = fakeStream(arrow);
    follow(stream);
    expect(stream.requestPointerLock).not.toHaveBeenCalled();
    await stream.setCursor("none");
    stream.settle();
    expect(stream.doc.pointerLockElement).not.toBeNull();
    await stream.setCursor(arrow);
    stream.settle();
    expect(stream.doc.pointerLockElement).toBeNull();
  });

  it("курсор спрятан снова, пока мышь ещё отпускалась, — захват повторяется", async () => {
    const stream = fakeStream("none");
    follow(stream);
    stream.settle();
    await stream.setCursor(arrow);
    await stream.setCursor("none");
    stream.settle();
    await tick();
    stream.settle();
    expect(stream.doc.pointerLockElement).not.toBeNull();
  });

  it("зажатые клавиши при нашем отпускании не сбрасываются, потом — как обычно", async () => {
    const stream = fakeStream("none");
    follow(stream);
    stream.selkiesListens();
    stream.settle();
    await stream.setCursor(arrow);
    stream.settle();
    expect(stream.doc.pointerLockElement).toBeNull();
    expect(stream.releasedKeys).not.toHaveBeenCalled();
    await tick();
    stream.input.resetKeyboard();
    expect(stream.releasedKeys).toHaveBeenCalledTimes(1);
  });

  it("браузер отказал без жеста — захват по следующему клику, но только при спрятанном курсоре", async () => {
    const stream = fakeStream("none");
    stream.requestPointerLock.mockImplementationOnce(async () => {
      throw new Error("no gesture");
    });
    follow(stream);
    const click = () => stream.doc.dispatchEvent(new Event("mousedown"));
    click();
    expect(stream.requestPointerLock).toHaveBeenCalledTimes(2);
    stream.settle();
    await stream.setCursor(arrow);
    stream.settle();
    click();
    expect(stream.requestPointerLock).toHaveBeenCalledTimes(2);
  });

  it("игрок сам отпустил мышь — силой не перезахватываем", () => {
    const stream = fakeStream("none");
    follow(stream);
    stream.settle();
    stream.doc.exitPointerLock();
    stream.settle();
    expect(stream.requestPointerLock).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Shift+клик — захват держится и при видимом курсоре, пока игрок не отпустит", async () => {
    const stream = fakeStream(arrow);
    follow(stream);
    ctrlShiftClick(stream);
    void stream.requestPointerLock();
    stream.settle();
    await stream.setCursor("default");
    expect(stream.exitPointerLock).not.toHaveBeenCalled();

    stream.doc.exitPointerLock();
    stream.settle();
    await stream.setCursor("none");
    stream.settle();
    await stream.setCursor(arrow);
    stream.settle();
    expect(stream.doc.pointerLockElement).toBeNull();
  });

  it("Ctrl+Shift+клик во время захвата — игра, а не ручной захват", async () => {
    const stream = fakeStream("none");
    follow(stream);
    stream.settle();
    ctrlShiftClick(stream);
    await stream.setCursor(arrow);
    stream.settle();
    expect(stream.doc.pointerLockElement).toBeNull();
  });

  it("новый документ iframe — следим за его элементом", async () => {
    const stream = fakeStream(arrow);
    const frame = follow(stream);
    const reloaded = fakeStream(arrow);
    Object.assign(frame, {
      contentWindow: reloaded.win,
      contentDocument: reloaded.doc,
    });
    frame.dispatchEvent(new Event("load"));
    await reloaded.setCursor("none");
    await stream.setCursor("none");
    expect(reloaded.requestPointerLock).toHaveBeenCalledTimes(1);
    expect(stream.requestPointerLock).not.toHaveBeenCalled();
  });

  it("Selkies ещё не создал ввод — ждём его", async () => {
    const stream = fakeStream("none");
    stream.win["webrtcInput"] = undefined;
    follow(stream);
    expect(stream.requestPointerLock).not.toHaveBeenCalled();
    stream.win["webrtcInput"] = stream.input;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(stream.requestPointerLock).toHaveBeenCalledTimes(1);
  });

  it("stop отпускает мышь и больше не следит", async () => {
    const stream = fakeStream("none");
    follow(stream);
    stream.selkiesListens();
    stream.settle();
    stop();
    expect(stream.exitPointerLock).toHaveBeenCalledTimes(1);
    stream.settle();
    // Выход из полного экрана: клавиши отпускает сам Selkies.
    expect(stream.releasedKeys).toHaveBeenCalledTimes(1);
    await stream.setCursor(arrow);
    await stream.setCursor("none");
    expect(stream.requestPointerLock).toHaveBeenCalledTimes(1);
  });
});

describe("followGameCursor в окне: захват по клику", () => {
  /** Документ с меткой образа, фокусом и телом, до которого доходят клавиши. */
  const windowed = (cursor: string, { meta = true, focused = true } = {}) => {
    const stream = fakeStream(cursor);
    const sent: string[] = [];
    const body = new EventTarget();
    for (const type of ["keydown", "keyup"])
      body.addEventListener(type, (event) =>
        sent.push(`${type} ${(event as KeyboardEvent).code}`),
      );
    Object.assign(stream.doc, {
      body,
      hasFocus: () => focused,
      querySelector: () => (meta ? {} : null),
    });
    const win = Object.assign(new EventTarget(), stream.win, {
      document: stream.doc,
      KeyboardEvent,
    });
    stream.win = win as unknown as Record<string, unknown>;
    stop = followGameCursor(fakeFrame(stream), { afterClick: true });
    const click = () => {
      stream.doc.dispatchEvent(new Event("mousedown"));
      stream.settle();
    };
    /** Мышь отпустил браузер. */
    const release = () => {
      stream.doc.exitPointerLock();
      stream.settle();
    };
    const pressEscape = () =>
      win.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape" }));
    return { ...stream, sent, click, release, pressEscape };
  };
  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  it("до клика не захватывает, хотя курсор спрятан; клик захватывает", async () => {
    const stream = windowed("none");
    await stream.setCursor("none");
    expect(stream.requestPointerLock).not.toHaveBeenCalled();
    stream.click();
    expect(stream.doc.pointerLockElement).not.toBeNull();
  });

  it("клик при видимом курсоре мышь не забирает", () => {
    const stream = windowed(arrow);
    stream.click();
    expect(stream.requestPointerLock).not.toHaveBeenCalled();
  });

  it("меню игры отпускает мышь, продолжение — захватывает само; ушёл с игры — нет", async () => {
    const stream = windowed("none");
    stream.click();
    await stream.setCursor(arrow);
    stream.settle();
    await tick();
    expect(stream.doc.pointerLockElement).toBeNull();
    await stream.setCursor("none");
    stream.settle();
    expect(stream.doc.pointerLockElement).not.toBeNull();

    await stream.setCursor(arrow);
    stream.settle();
    await tick();
    stream.doc.dispatchEvent(new Event("mouseleave"));
    await stream.setCursor("none");
    stream.settle();
    expect(stream.doc.pointerLockElement).toBeNull();
    // Мышь отпускали мы — Esc игре не шлём.
    await wait(200);
    expect(stream.sent).toEqual([]);
  });

  it("Esc забрал браузер — передаём его игре, а мышь ждёт нового клика", async () => {
    const stream = windowed("none");
    stream.click();
    stream.release();
    await wait(200);
    expect(stream.sent).toEqual(["keydown Escape", "keyup Escape"]);
    await stream.setCursor("none");
    stream.settle();
    expect(stream.doc.pointerLockElement).toBeNull();
    stream.click();
    expect(stream.doc.pointerLockElement).not.toBeNull();
  });

  it("Esc дошёл до страницы — мышь отпускаем сами, второй Esc не шлём", async () => {
    const stream = windowed("none");
    stream.click();
    stream.pressEscape();
    await wait(120);
    stream.settle();
    expect(stream.doc.pointerLockElement).toBeNull();
    await wait(200);
    expect(stream.sent).toEqual([]);
  });

  it("переключились на другое окно — это не Esc", async () => {
    const stream = windowed("none", { focused: false });
    stream.click();
    stream.release();
    await wait(200);
    expect(stream.sent).toEqual([]);
  });

  it("образ не сообщает о спрятанном курсоре — не захватываем", () => {
    const stream = windowed("none", { meta: false });
    stream.click();
    expect(stream.requestPointerLock).not.toHaveBeenCalled();
  });
});
