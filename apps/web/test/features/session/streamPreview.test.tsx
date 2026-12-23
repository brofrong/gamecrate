import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { SessionView } from "@cg/rpc";
import { fireEvent, render, screen } from "@testing-library/react";
import { Player } from "../../../src/features/session/Player";
import { previewStyle } from "../../../src/features/session/streamPreview";

const slot = { left: 1000, top: 40, width: 320, height: 180 };

describe("previewStyle", () => {
  it("scales a 16:9 window straight into the slot", () => {
    expect(
      previewStyle({ left: 0, top: 0, width: 1280, height: 720 }, slot),
    ).toEqual({
      transform: "translate(1000px, 40px) scale(0.25)",
      transformOrigin: "0 0",
      clipPath: "inset(0px 0px round 32px)",
      zIndex: "30",
    });
  });

  it("cuts the bars around the picture: sides of a wide window, top and bottom of a phone", () => {
    // Кадр 1280×720 в окне 1480×720 — поля по 100 px слева и справа.
    expect(
      previewStyle({ left: 0, top: 0, width: 1480, height: 720 }, slot),
    ).toMatchObject({
      transform: "translate(975px, 40px) scale(0.25)",
      clipPath: "inset(0px 100px round 32px)",
    });
    // Кадр 640×360 в окне 640×1000 — поля по 320 px сверху и снизу.
    expect(
      previewStyle({ left: 0, top: 0, width: 640, height: 1000 }, slot),
    ).toMatchObject({
      transform: "translate(1000px, -120px) scale(0.5)",
      clipPath: "inset(320px 0px round 16px)",
    });
  });

  it("game between panels: stays below the overlays, corners keep their size", () => {
    expect(
      previewStyle({ left: 0, top: 0, width: 1280, height: 720 }, slot, {
        radiusPx: 14,
        zIndex: "",
      }),
    ).toMatchObject({ clipPath: "inset(0px 0px round 56px)", zIndex: "" });
  });

  it("no layout yet: no preview", () => {
    const empty = { left: 0, top: 0, width: 0, height: 0 };
    expect(previewStyle(empty, slot)).toBeNull();
    expect(
      previewStyle({ left: 0, top: 0, width: 1280, height: 720 }, empty),
    ).toBeNull();
  });
});

const view = (patch: Partial<SessionView> = {}) =>
  ({
    id: "0b5c1a52-7f4e-4f1e-9a43-3c1d2e5f6a7b",
    appId: 620,
    gameName: "Portal 2",
    state: "starting",
    streamReady: true,
    failReason: null,
    idleDeadline: null,
    installPercent: null,
    stage: "login",
    installStage: null,
    hadInstall: false,
    timing: null,
    playedSeconds: 0,
    previousPlayedAt: null,
    createdAt: "2026-12-23T10:00:00.000Z",
    queue: null,
    limit: null,
    stopRequested: false,
    installExpected: false,
    streamToken: null,
    steamDialog: null,
    ...patch,
  }) satisfies SessionView;

const noop = () => {};
const player = (v: SessionView) => (
  <Player
    view={v}
    onExit={noop}
    onHere={noop}
    onLibrary={noop}
    onPlayAgain={noop}
  />
);
const picture = () =>
  screen.queryByRole("button", { name: "Открыть трансляцию" });
const frameOf = (container: HTMLElement) =>
  container.querySelector("iframe") as HTMLIFrameElement;

/** happy-dom не считает раскладку: окно 1280×720, место под картинку — `slotTop`. */
let slotTop = 40;
const layout = () =>
  spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return this.tagName === "BUTTON"
        ? new DOMRect(1000, slotTop, 320, 180)
        : new DOMRect(0, 0, 1280, 720);
    },
  );
let rects: ReturnType<typeof layout> | undefined;

afterEach(() => {
  rects?.mockRestore();
  rects = undefined;
  slotTop = 40;
});

describe("stream preview on the loading screen", () => {
  it("shows the running stream in the slot, still without input", () => {
    rects = layout();
    const { container } = render(player(view()));
    expect(picture()).not.toBeNull();
    const frame = frameOf(container);
    expect(frame.style.transform).toBe("translate(1000px, 40px) scale(0.25)");
    expect(frame.style.zIndex).toBe("30");
    expect(frame.hasAttribute("inert")).toBe(true);
  });

  it("a click opens the same stream full size", () => {
    rects = layout();
    const { container } = render(player(view()));
    const frame = frameOf(container);
    fireEvent.click(picture() as HTMLElement);
    expect(screen.queryByRole("region", { name: "Загрузка игры" })).toBeNull();
    expect(frameOf(container)).toBe(frame);
    expect(frame.style.transform).toBe("");
    expect(frame.style.clipPath).toBe("");
    expect(frame.style.zIndex).toBe("");
    expect(frame.hasAttribute("inert")).toBe(false);
  });

  it("follows the slot when the loading screen scrolls or the window resizes", () => {
    rects = layout();
    const { container } = render(player(view()));
    const frame = frameOf(container);
    slotTop = -20;
    fireEvent.scroll(screen.getByRole("region", { name: "Загрузка игры" }));
    expect(frame.style.transform).toBe("translate(1000px, -20px) scale(0.25)");
    slotTop = 60;
    fireEvent(window, new Event("resize"));
    expect(frame.style.transform).toBe("translate(1000px, 60px) scale(0.25)");
  });

  it("a normal launch keeps the stream covered; the game window drops the preview", () => {
    rects = layout();
    const now = new Date().toISOString();
    const normal = view({
      stage: "steam",
      timing: {
        serverNow: now,
        launch: [
          { stage: "steam", startedAt: now, endedAt: null, normMs: 30_000 },
        ],
        install: [],
        launchNormMs: null,
      },
    });
    const { container, rerender } = render(player(normal));
    const frame = frameOf(container);
    expect(picture()).toBeNull();
    expect(frame.style.transform).toBe("");

    rerender(player(view()));
    expect(frame.style.transform).not.toBe("");
    rerender(player(view({ state: "playing", stage: "visible" })));
    expect(frameOf(container)).toBe(frame);
    expect(frame.style.transform).toBe("");
  });

  it("no picture before the stream is ready and none carried to the next session", () => {
    rects = layout();
    const { container, rerender } = render(
      player(view({ streamReady: false })),
    );
    expect(picture()).toBeNull();
    rerender(player(view()));
    expect(picture()).not.toBeNull();
    rerender(
      player(
        view({
          id: "5f0e3c2a-1b4d-4e6f-8a9b-0c1d2e3f4a5b",
          streamReady: false,
          stage: "computer",
        }),
      ),
    );
    expect(picture()).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
  });

  it("takes the place of the cover instead of pushing the steps down", () => {
    const { container, rerender } = render(
      player(view({ streamReady: false })),
    );
    const cover = () => container.querySelector('img[src*="library_600x900"]');
    expect(cover()?.className).not.toContain("max-[1500px]:hidden");

    rerender(player(view()));
    expect(picture()?.closest("header")).toBeNull();
    expect(cover()?.className).toContain("max-[1500px]:hidden");
  });
});
