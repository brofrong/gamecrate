// Экранный геймпад в плеере: ряд кнопок, меню, полный экран и захват мыши.
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { defaultStreamSettings, type SessionView } from "@cg/rpc";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Player } from "../../../src/features/session/Player";
import { type Device, setDevice } from "../gamepad/helpers";

const view = (patch: Partial<SessionView> = {}): SessionView => ({
  id: "0b5c1a52-7f4e-4f1e-9a43-3c1d2e5f6a7b",
  appId: 620,
  gameName: "Portal 2",
  state: "playing",
  streamReady: true,
  failReason: null,
  idleDeadline: null,
  installPercent: null,
  stage: null,
  installStage: null,
  hadInstall: false,
  timing: null,
  playedSeconds: 0,
  previousPlayedAt: null,
  createdAt: "2026-10-17T10:00:00.000Z",
  queue: null,
  limit: null,
  stopRequested: false,
  installExpected: false,
  streamToken: null,
  steamDialog: null,
  ...patch,
});

const noop = () => {};
const originalFullscreen = HTMLElement.prototype.requestFullscreen;
const originalOrientation = Object.getOwnPropertyDescriptor(
  window.screen,
  "orientation",
);
let fullscreenElement: Element | null = null;
const lock = mock(async (_to: string) => {});

const define = (target: object, key: string, value: unknown) =>
  Object.defineProperty(target, key, { configurable: true, value });

beforeEach(() => {
  localStorage.clear();
  fullscreenElement = null;
  lock.mockClear();
  lock.mockImplementation(async () => {});
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => fullscreenElement,
  });
  define(document, "fullscreenEnabled", true);
  define(window.screen, "orientation", { lock });
  HTMLElement.prototype.requestFullscreen = async () => {
    fullscreenElement = document.querySelector("main");
    document.dispatchEvent(new Event("fullscreenchange"));
  };
});
afterEach(() => {
  localStorage.clear();
  HTMLElement.prototype.requestFullscreen = originalFullscreen;
  Reflect.deleteProperty(document, "fullscreenElement");
  Reflect.deleteProperty(document, "fullscreenEnabled");
  Reflect.deleteProperty(window.screen, "orientation");
  if (originalOrientation !== undefined)
    Object.defineProperty(window.screen, "orientation", originalOrientation);
});

const start = (
  device: Device,
  patch: Partial<SessionView> = {},
  orientation = "landscape",
  seen = true,
) => {
  setDevice(device, orientation);
  const result = render(
    <Player
      view={view(patch)}
      onExit={noop}
      onHere={noop}
      onLibrary={noop}
      onPlayAgain={noop}
      streamSettings={{
        settings: {
          ...defaultStreamSettings,
          menuTourSeen: true,
          fullscreenTutorialSeen: seen,
        },
        loaded: true,
        update: noop,
      }}
    />,
  );
  const frame = result.container.querySelector("iframe") as HTMLIFrameElement;
  return { ...result, frame };
};

const button = (name: string) => screen.queryByRole("button", { name });
const row = () => within(screen.getByTestId("menu-row"));
const openMenu = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Меню" }));
  await act(async () => {});
};
const goFullscreen = async () => {
  fireEvent.click(screen.getByRole("button", { name: "На весь экран" }));
  await act(async () => {});
};

describe("экранный геймпад в игре", () => {
  it("телефон: кнопки видны, три значка в одном ряду", () => {
    start("phone");
    expect(screen.getByLabelText("Левый стик")).toBeTruthy();
    expect(
      row()
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Скрыть геймпад", "На весь экран", "Меню"]);
    expect(screen.queryByTestId("fullscreen-row")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Скрыть геймпад" }));
    expect(screen.queryByLabelText("Левый стик")).toBeNull();
    expect(button("Показать геймпад")).not.toBeNull();
  });

  it("компьютер: ничего нового", async () => {
    start("desktop");
    expect(button("Скрыть геймпад")).toBeNull();
    expect(button("Показать геймпад")).toBeNull();
    expect(screen.getByTestId("fullscreen-row")).toBeTruthy();
    await openMenu();
    expect(screen.queryByText("Экранный геймпад")).toBeNull();
  });

  it("под экраном загрузки геймпада нет", () => {
    start("phone", { state: "starting", stage: "login" });
    expect(screen.queryByLabelText("Левый стик")).toBeNull();
  });

  it("меню: «Показывать» и «Настроить кнопки»", async () => {
    start("phone");
    await openMenu();
    const shown = screen.getByRole("switch", { name: "Показывать" });
    expect(shown.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(shown);
    expect(screen.queryByLabelText("Левый стик")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Настроить кнопки" }));
    await act(async () => {});
    expect(
      screen.getByRole("dialog", { name: "Настройка экранного геймпада" }),
    ).toBeTruthy();
    expect(button("Меню")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));
    expect(screen.getByLabelText("Левый стик")).toBeTruthy();
    expect(button("Меню")).not.toBeNull();
  });

  it("вертикально настройка недоступна", async () => {
    start("phone", {}, "portrait");
    await openMenu();
    expect(
      screen
        .getByRole("button", { name: "Настроить кнопки" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("полный экран поворачивает телефон; отказ не мешает", async () => {
    lock.mockImplementation(async () => {
      throw new Error("NotSupportedError");
    });
    start("phone");
    await goFullscreen();
    expect(lock).toHaveBeenCalledWith("landscape");
    expect(fullscreenElement?.tagName).toBe("MAIN");
    expect(button("Выйти из полного экрана")).not.toBeNull();
  });

  it("на компьютере полный экран экран не поворачивает", async () => {
    start("desktop");
    await goFullscreen();
    expect(lock).not.toHaveBeenCalled();
  });

  it("iPhone: полного экрана нет — ни кнопки, ни обучения", () => {
    define(document, "fullscreenEnabled", undefined);
    start("phone", {}, "landscape", false);
    expect(button("На весь экран")).toBeNull();
    expect(screen.queryByText("на весь экран")).toBeNull();
    expect(button("Меню")).not.toBeNull();
  });

  it("телефон со стилусом: скрыли геймпад в полном экране — ряд остаётся", async () => {
    start("stylusPhone");
    await goFullscreen();
    fireEvent.click(screen.getByRole("button", { name: "Скрыть геймпад" }));
    await act(async () => {});
    expect(button("Показать геймпад")).not.toBeNull();
    expect(button("Меню")).not.toBeNull();
  });

  it("ноутбук с сенсорным экраном: геймпад виден — ряд остаётся, мышь свободна", async () => {
    const { frame } = start("touchLaptop");
    fireEvent.click(screen.getByRole("button", { name: "Показать геймпад" }));
    const requestPointerLock = mock(async () => {});
    const doc = Object.assign(new EventTarget(), {
      pointerLockElement: null,
      exitPointerLock: noop,
    });
    define(frame, "contentDocument", doc);
    define(frame, "contentWindow", {
      focus: noop,
      webrtcInput: { element: { requestPointerLock } },
      postMessage: noop,
      addEventListener: noop,
      removeEventListener: noop,
    });
    await goFullscreen();
    const click = () =>
      doc.dispatchEvent(Object.assign(new Event("mousedown"), { button: 0 }));
    click();
    expect(requestPointerLock).not.toHaveBeenCalled();

    // Скрыли — всё как у обычной мыши: ряда нет, клик захватывает.
    fireEvent.click(screen.getByRole("button", { name: "Скрыть геймпад" }));
    await waitFor(() => expect(button("Меню")).toBeNull());
    click();
    expect(requestPointerLock).toHaveBeenCalled();
  });
});
