import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppUpdatePopup } from "../../../src/features/download";

const APK = "https://site.test/download/desktop/0.1.3/GameCrate_0.1.3.apk";

let calls: Array<[string, unknown]> = [];
const inApp = (version: string, os = "android") =>
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args?: unknown) => {
        calls.push([cmd, args]);
        return cmd === "app_info" ? { version, os } : undefined;
      },
    },
  });

const manifest = (downloads: unknown) =>
  spyOn(globalThis, "fetch").mockImplementation((async () =>
    Response.json({ version: "0.1.3", downloads })) as unknown as typeof fetch);

let fetched: ReturnType<typeof manifest>;

beforeEach(() => {
  calls = [];
  window.localStorage.clear();
  fetched = manifest({ android: { url: APK, size: 1 } });
});

afterEach(() => {
  fetched.mockRestore();
  window.localStorage.clear();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const popup = () =>
  screen.queryByRole("region", { name: "Новая версия приложения" });

describe("AppUpdatePopup", () => {
  it("an older Android app is offered the APK, opened in the system browser", async () => {
    inApp("0.1.2");
    render(<AppUpdatePopup />);
    expect(await screen.findByText("Вышла новая версия 0.1.3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Скачать" }));
    await waitFor(() =>
      expect(calls).toContainEqual(["open_external", { url: APK }]),
    );
  });

  it("nothing for the current version", async () => {
    inApp("0.1.3");
    render(<AppUpdatePopup />);
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    await settle();
    expect(popup()).toBeNull();
  });

  it("nothing in a browser or in the computer app: the manifest is not requested", async () => {
    render(<AppUpdatePopup />);
    inApp("0.1.2", "macos");
    render(<AppUpdatePopup />);
    await settle();
    expect(popup()).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("nothing when the release has no Android file", async () => {
    fetched.mockRestore();
    fetched = manifest({ windows: { url: "https://site.test/a.exe" } });
    inApp("0.1.2");
    render(<AppUpdatePopup />);
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    await settle();
    expect(popup()).toBeNull();
  });

  it("closed → hidden for a day, then back", async () => {
    inApp("0.1.2");
    const first = render(<AppUpdatePopup />);
    fireEvent.click(await screen.findByRole("button", { name: "Скрыть" }));
    expect(popup()).toBeNull();
    first.unmount();

    const second = render(<AppUpdatePopup />);
    await settle();
    expect(popup()).toBeNull();
    second.unmount();

    const now = spyOn(Date, "now").mockReturnValue(
      Date.now() + 25 * 60 * 60 * 1000,
    );
    try {
      render(<AppUpdatePopup />);
      expect(await screen.findByText("Вышла новая версия 0.1.3")).toBeTruthy();
    } finally {
      now.mockRestore();
    }
  });
});
