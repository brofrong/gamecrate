import { describe, expect, it, mock } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RouterProvider } from "@tanstack/react-router";
import { authStub } from "../../moduleStubs";
import { testRouter } from "../../router";

// Все имена `src/features/auth/client` (подмена — на весь прогон, см. `moduleStubs.ts`).
mock.module("../../../src/features/auth/client", authStub);

const { CoverWall } = await import("../../../src/features/landing/CoverWall");
const { Hero } = await import("../../../src/features/landing/Hero");
const { HowItWorks } = await import("../../../src/features/landing/HowItWorks");
const { Plans, formatRub } =
  await import("../../../src/features/landing/Plans");
const { FaqChat } = await import("../../../src/features/landing/FaqChat");
const { Achievements } =
  await import("../../../src/features/landing/Achievements");
const { StreamVideo } =
  await import("../../../src/features/landing/StreamVideo");
const { achievements, faq, headerUrl, heroAppIds, plans, platforms, steps } =
  await import("../../../src/features/landing/data");

const activeStep = () =>
  document.querySelector("[data-active] h3")?.textContent;

// happy-dom объявляет IntersectionObserver, но не вызывает колбэк — подменяем
// наблюдателем, который сразу сообщает «виден» (как в `canvasLoop.test.tsx`).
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pointer = (type: string, pointerType: string) => {
  const e = new MouseEvent(type, { bubbles: true, clientX: 10, clientY: 10 });
  Object.defineProperty(e, "pointerType", { value: pointerType });
  return e;
};

const stubMotion = (reduced: boolean) => {
  window.matchMedia = (() => ({
    matches: reduced,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
};

describe("landing sections", () => {
  it("cover falls back to header.jpg once, then stays dark", () => {
    stubMotion(true);
    render(<CoverWall rows={1} perRow={1} />);
    const img = document.querySelector("img");
    if (!img) throw new Error("no cover");
    const fallback = headerUrl(heroAppIds[0] as number);
    fireEvent.error(img);
    expect(img.getAttribute("src")).toBe(fallback);
    fireEvent.error(img);
    expect(img.getAttribute("src")).toBe(fallback);
    expect(img.closest("[data-failed]")).toBeTruthy();
  });

  it("rows drift when motion is allowed", async () => {
    stubMotion(false);
    render(<CoverWall rows={1} perRow={1} />);
    await waitFor(() =>
      expect(
        document.querySelector<HTMLElement>("[data-row]")?.style.transform,
      ).not.toBe(""),
    );
  });

  it("rows do not drift when motion is reduced", async () => {
    stubMotion(true);
    render(<CoverWall rows={2} perRow={2} />);
    await sleep(120);
    const rows = document.querySelectorAll<HTMLElement>("[data-row]");
    expect(rows.length).toBe(2);
    rows.forEach((row) => expect(row.style.transform).toBe(""));
  });

  it("mouse holds the row under the pointer, touch does not", () => {
    stubMotion(false);
    render(<CoverWall rows={1} perRow={1} />);
    const row = document.querySelector<HTMLElement>("[data-row]");
    if (!row) throw new Error("no row");
    const section = row.parentElement?.parentElement;
    if (!section) throw new Error("no section");
    document.elementFromPoint = () => row;
    section.dispatchEvent(pointer("pointermove", "touch"));
    expect(row.classList.contains("hold")).toBe(false);
    section.dispatchEvent(pointer("pointermove", "mouse"));
    expect(row.classList.contains("hold")).toBe(true);
    section.dispatchEvent(pointer("pointerleave", "mouse"));
    expect(row.classList.contains("hold")).toBe(false);
  });

  it("hero renders platforms, perks and play button", async () => {
    stubMotion(true);
    render(<RouterProvider router={testRouter(<Hero />)} />);
    expect(await screen.findByRole("link", { name: "Играть" })).toBeTruthy();
    for (const p of platforms) expect(screen.getByText(p)).toBeTruthy();
    expect(screen.getByText("До 1440p · 60 FPS")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/бесплатно|4090/);
  });

  it("шаги «Комнаты игр» переключаются по клику", () => {
    stubMotion(false);
    render(<HowItWorks />);
    for (const s of steps)
      expect(
        screen.getByRole("heading", { name: s.title, level: 3 }),
      ).toBeTruthy();
    expect(activeStep()).toBe("Привяжи Steam");
    expect(document.querySelector("video")).toBeNull();
    fireEvent.click(screen.getByRole("heading", { name: "Нажми Играть" }));
    expect(activeStep()).toBe("Нажми Играть");
    const video = document.querySelector("video");
    expect(video).toBeTruthy();
    fireEvent.playing(video as HTMLVideoElement);
    expect(screen.getByText("● 60 FPS · 14 ms")).toBeTruthy();
  });

  it("нажатая обложка запускает именно эту игру", async () => {
    stubMotion(false);
    const native = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver =
      VisibleObserver as unknown as typeof IntersectionObserver;
    try {
      render(<HowItWorks />);
      fireEvent.click(screen.getByRole("heading", { name: "Выбери игру" }));
      fireEvent.click(
        screen.getByRole("button", { name: "Запустить Cyberpunk 2077" }),
      );
      await waitFor(() => expect(activeStep()).toBe("Нажми Играть"));
      expect(document.querySelector("video")?.getAttribute("src")).toContain(
        "cyberpunk",
      );
    } finally {
      globalThis.IntersectionObserver = native;
    }
  });

  it("reduced motion: сразу кадр игры, ролик не грузится", () => {
    stubMotion(true);
    render(<HowItWorks />);
    expect(activeStep()).toBe("Нажми Играть");
    const video = document.querySelector("video");
    expect(video?.getAttribute("poster")).toBeTruthy();
    expect(video?.hasAttribute("src")).toBe(false);
  });

  it("plans show three tiers with placeholder badge", async () => {
    render(<RouterProvider router={testRouter(<Plans />)} />);
    expect(
      await screen.findByText("цены и цифры — предварительные"),
    ).toBeTruthy();
    for (const p of plans) {
      expect(screen.getByRole("heading", { name: p.name })).toBeTruthy();
    }
    expect(screen.getByText("ПОПУЛЯРНЫЙ")).toBeTruthy();
    expect(screen.getAllByText("RTX A5000").length).toBe(plans.length);
    expect(formatRub(1490)).toBe("1\u202f490\u00a0₽");
    expect(formatRub(37)).toBe("37\u00a0₽");
    expect(screen.getAllByRole("link", { name: "Выбрать" }).length).toBe(3);
  });

  it("ачивки: восемь настоящих значков, без «скоро»", () => {
    const { container } = render(<Achievements />);
    expect(achievements).toHaveLength(8);
    for (const a of achievements)
      expect(screen.getByText(a.title)).toBeTruthy();
    expect(container.querySelectorAll("svg")).toHaveLength(8);
    expect(container.textContent).not.toContain("скоро");
  });

  it("faq renders all pairs", () => {
    render(<FaqChat />);
    for (const { q, a, app } of faq) {
      expect(screen.getByText(q)).toBeTruthy();
      expect(screen.getByText(app ? `${a} ${app}` : a)).toBeTruthy();
    }
  });

  it("faq section is centered", () => {
    render(<FaqChat />);
    const h2 = screen.getByRole("heading", { name: "Обычно спрашивают" });
    expect(h2.closest(".text-center")).toBeTruthy();
    expect(
      document.querySelector("[data-msg]")?.parentElement?.className,
    ).toContain("mx-auto");
  });

  it("stream video is a muted loop with a poster", () => {
    stubMotion(false);
    render(<StreamVideo />);
    const v = document.querySelector("video") as HTMLVideoElement;
    expect(v.getAttribute("src")).toContain("landing-stream");
    expect(v.getAttribute("src")).toContain(".mp4");
    expect(v.getAttribute("poster")).toContain("landing-stream");
    expect(v.muted).toBe(true);
    expect(v.loop).toBe(true);
    expect(v.hasAttribute("playsinline")).toBe(true);
    expect(v.getAttribute("preload")).toBe("none");
  });

  it("hd stream video takes the big clip", () => {
    stubMotion(false);
    render(<StreamVideo hd />);
    const v = document.querySelector("video") as HTMLVideoElement;
    expect(v.getAttribute("src")).toContain("landing-stream-hd");
    expect(v.getAttribute("poster")).toContain("landing-stream-hd");
  });

  it("stream video plays only when visible, active and motion is allowed", () => {
    const play = mock(() => Promise.resolve());
    const pause = mock(() => {});
    const proto = HTMLMediaElement.prototype;
    const original = { play: proto.play, pause: proto.pause };
    proto.play = play as never;
    proto.pause = pause as never;
    try {
      stubMotion(false);
      const a = render(<StreamVideo />);
      expect(play).toHaveBeenCalledTimes(1);
      a.rerender(<StreamVideo active={false} />);
      expect(pause).toHaveBeenCalled();
      expect(play).toHaveBeenCalledTimes(1);
      a.unmount();
      play.mockClear();
      stubMotion(true);
      render(<StreamVideo />);
      expect(play).not.toHaveBeenCalled();
    } finally {
      proto.play = original.play;
      proto.pause = original.pause;
    }
  });
});
