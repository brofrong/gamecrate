import { describe, expect, it, mock } from "bun:test";
import { render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import {
  type CanvasLoopOptions,
  type DrawFrame,
  useCanvasLoop,
} from "../../../src/shared/lib/useCanvasLoop";

const stubMotion = (reduced: boolean) => {
  window.matchMedia = (() => ({
    matches: reduced,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
};
const fakeCtx = { setTransform() {}, clearRect() {} };

// happy-dom объявляет IntersectionObserver, но никогда не вызывает колбэк —
// подменяем наблюдателем, который сразу сообщает «виден».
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

function Probe({
  draw,
  options,
}: {
  draw: DrawFrame;
  options?: CanvasLoopOptions;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useCanvasLoop(ref, draw, options);
  return (
    <div style={{ width: 300, height: 100 }}>
      <canvas ref={ref} />
    </div>
  );
}

describe("canvas loop", () => {
  it("canvas loop is a no-op without a 2d context", async () => {
    stubMotion(false);
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    const draw = mock(() => {});
    render(<Probe draw={draw} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(draw).not.toHaveBeenCalled();
  });

  it("canvas loop draws once when motion is reduced", async () => {
    stubMotion(true);
    HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as never;
    const draw = mock(() => {});
    render(<Probe draw={draw} />);
    await waitFor(() => expect(draw).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("canvas loop keeps drawing when motion is allowed", async () => {
    stubMotion(false);
    HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as never;
    const draw = mock(() => {});
    render(<Probe draw={draw} />);
    await waitFor(() => expect(draw.mock.calls.length).toBeGreaterThan(2));
  });

  // happy-dom не считает раскладку: размер сцены подменяем.
  const withStage = async (
    ratio: number,
    run: (canvas: () => HTMLCanvasElement) => Promise<void>,
  ) => {
    const rect = Element.prototype.getBoundingClientRect;
    const before = window.devicePixelRatio;
    Element.prototype.getBoundingClientRect = () =>
      ({ width: 300, height: 100, top: 0, left: 0 }) as DOMRect;
    Object.defineProperty(window, "devicePixelRatio", {
      value: ratio,
      configurable: true,
    });
    try {
      await run(() => document.querySelector("canvas") as HTMLCanvasElement);
    } finally {
      Element.prototype.getBoundingClientRect = rect;
      Object.defineProperty(window, "devicePixelRatio", {
        value: before,
        configurable: true,
      });
    }
  };

  it("canvas density follows the screen, capped by maxRatio", async () => {
    stubMotion(true);
    HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as never;
    await withStage(3, async (canvas) => {
      const free = render(<Probe draw={() => {}} />);
      expect(canvas().width).toBe(900);
      free.unmount();
      render(<Probe draw={() => {}} options={{ maxRatio: 2 }} />);
      expect(canvas().width).toBe(600);
    });
  });

  it("slow frames drop the density to 1, fast ones keep it", async () => {
    stubMotion(false);
    HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as never;
    const original = window.requestAnimationFrame;
    let next: FrameRequestCallback | undefined;
    window.requestAnimationFrame = globalThis.requestAnimationFrame = ((
      cb: FrameRequestCallback,
    ) => {
      next = cb;
      return 1;
    }) as never;
    const play = (step: number) => {
      for (let i = 1, t = 0; i <= 130; i++) {
        t += step;
        const cb = next;
        next = undefined;
        cb?.(t);
      }
    };
    try {
      await withStage(2, async (canvas) => {
        const options = { slowFrameMs: 24 };
        const fast = render(<Probe draw={() => {}} options={options} />);
        play(16);
        expect(canvas().width).toBe(600);
        fast.unmount();
        render(<Probe draw={() => {}} options={options} />);
        play(40);
        expect(canvas().width).toBe(300);
      });
    } finally {
      window.requestAnimationFrame = globalThis.requestAnimationFrame =
        original as never;
    }
  });
});
