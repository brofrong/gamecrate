import { afterEach, describe, expect, it } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { techNotes } from "../../../../src/features/landing/data";
import {
  sceneKeyOf,
  TechScene,
} from "../../../../src/features/landing/tech/TechScene";

class VisibleObserver {
  constructor(private readonly cb: IntersectionObserverCallback) {}
  observe(target: Element) {
    this.cb(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as never,
    );
  }
  unobserve() {}
  disconnect() {}
}
window.IntersectionObserver = VisibleObserver as never;

const stubMedia = (...on: string[]) => {
  window.matchMedia = ((query: string) => ({
    matches: on.some((part) => query.includes(part)),
    addEventListener() {},
    removeEventListener() {},
  })) as never;
};
/** Контекст-заглушка: любой метод возвращает её же. */
const fakeCtx: object = new Proxy(() => fakeCtx, {
  get: (_, key) => (key === "then" ? undefined : fakeCtx),
  set: () => true,
});
const canvasContext = (ctx: object | null) => {
  HTMLCanvasElement.prototype.getContext = (() => ctx) as never;
};
const rect = Element.prototype.getBoundingClientRect;
/** happy-dom не считает раскладку. */
const stubSize = (width: number, height: number) => {
  Element.prototype.getBoundingClientRect = () =>
    ({ width, height, top: 0, left: 0, bottom: height }) as DOMRect;
};
afterEach(() => {
  Element.prototype.getBoundingClientRect = rect;
});

const track = () => document.querySelector("#tech .h-\\[300vh\\]");

describe("сцена «Технология»", () => {
  it("без canvas остаются заголовок и заметки", () => {
    stubMedia();
    canvasContext(null);
    render(<TechScene />);
    expect(
      screen.getByRole("heading", { name: "GPU там. Игра здесь." }),
    ).toBeTruthy();
    for (const n of techNotes) expect(screen.getByText(n.title)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/контейнер/i);
  });

  it("обычно сцена закреплена на длинной дорожке", () => {
    stubMedia();
    canvasContext(null);
    render(<TechScene />);
    expect(track()).toBeTruthy();
    expect(document.querySelector("#tech .sticky")).toBeTruthy();
  });

  it("reduced motion: ни закрепления, ни клавиш", async () => {
    stubMedia("prefers-reduced-motion");
    canvasContext(fakeCtx);
    stubSize(1440, 680);
    render(<TechScene />);
    expect(track()).toBeNull();
    expect(document.querySelector("#tech .sticky")).toBeNull();
    // Подписи появляются после первого кадра: он должен повториться уже с ними.
    await waitFor(() =>
      expect(
        screen.getByText("1440p").parentElement?.parentElement?.style.opacity,
      ).toBe("1"),
    );
    expect(document.querySelectorAll("#tech button").length).toBe(0);
    expect(screen.queryByText(/Нажми клавишу/)).toBeNull();
  });

  it("низкое окно: сцена не закреплена, но живая — клавиша нажимается", async () => {
    stubMedia("max-height");
    canvasContext(fakeCtx);
    stubSize(1440, 680);
    render(<TechScene />);
    expect(track()).toBeNull();
    const key = await waitFor(() =>
      screen.getByRole("button", { name: "Отправить D в облако" }),
    );
    fireEvent.click(key);
    await waitFor(() => expect(key.className).toContain("translate-y"));
  });

  it("видео занимает всю сцену: играет, пока видна любая её часть", () => {
    stubMedia();
    canvasContext(null);
    render(<TechScene />);
    const video = document.querySelector("#tech video");
    expect(video?.className).toContain("inset-0");
    expect(video?.className).toContain("size-full");
  });

  it("без canvas клавиш нет, и нажать их не предлагаем", () => {
    stubMedia();
    canvasContext(null);
    render(<TechScene />);
    const hint = screen.getByText(/Нажми клавишу/);
    expect(hint.style.visibility).toBe("hidden");
  });

  it("на маленьком ноутбуке в строке цифр нет разрешения", async () => {
    stubMedia("max-height");
    canvasContext(fakeCtx);
    stubSize(360, 330);
    render(<TechScene />);
    await waitFor(() => screen.getByText(/FPS/));
    expect(screen.queryByText("1440p")).toBeNull();
  });

  it("клавиатура нажимает клавиши сцены, но не при вводе текста", async () => {
    stubMedia("max-height");
    canvasContext(fakeCtx);
    stubSize(1440, 680);
    render(
      <>
        <input aria-label="поле" />
        <TechScene />
      </>,
    );
    const key = await waitFor(() =>
      screen.getByRole("button", { name: "Отправить S в облако" }),
    );
    fireEvent.keyDown(screen.getByLabelText("поле"), { code: "KeyS" });
    await new Promise((r) => setTimeout(r, 30));
    expect(key.className).not.toContain("translate-y");
    fireEvent.keyDown(document.body, { code: "KeyS" });
    await waitFor(() => expect(key.className).toContain("translate-y"));
  });

  it("клавишу узнаём по физической кнопке, сочетания пропускаем", () => {
    const event = (init: KeyboardEventInit) =>
      new KeyboardEvent("keydown", init);
    expect(sceneKeyOf(event({ code: "KeyW", key: "ц" }))).toBe("W");
    expect(sceneKeyOf(event({ code: "KeyW", ctrlKey: true }))).toBeUndefined();
    expect(sceneKeyOf(event({ code: "KeyW", metaKey: true }))).toBeUndefined();
    expect(sceneKeyOf(event({ code: "KeyD", repeat: true }))).toBeUndefined();
    expect(sceneKeyOf(event({ code: "KeyQ" }))).toBeUndefined();
  });
});
