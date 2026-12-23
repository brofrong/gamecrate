import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { RouterProvider } from "@tanstack/react-router";
import { DownloadLink } from "../../../src/features/download/DownloadLink";
import { LandingFooter } from "../../../src/features/landing/LandingFooter";
import { DownloadContent } from "../../../src/features/download/DownloadContent";
import { DownloadPage } from "../../../src/routes/download";
import {
  detectOs,
  type VisitorOs,
} from "../../../src/features/download/detectOs";
import {
  parseRelease,
  type Release,
} from "../../../src/features/download/desktopRelease";
import { testRouter } from "../../router";

const ua = {
  windows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  linux:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
  android:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36",
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
};

describe("detectOs", () => {
  it("по User-Agent: Windows, macOS, Linux", () => {
    expect(detectOs({ userAgent: ua.windows })).toBe("windows");
    expect(detectOs({ userAgent: ua.mac })).toBe("macos");
    expect(detectOs({ userAgent: ua.linux })).toBe("linux");
  });

  it("телефоны: Android (в UA он тоже Linux), iPhone и iPad", () => {
    expect(detectOs({ userAgent: ua.android })).toBe("android");
    expect(detectOs({ userAgent: ua.iphone })).toBe("ios");
    // iPadOS Safari пишет в UA «Macintosh», но у него сенсорный экран
    expect(detectOs({ userAgent: ua.mac, maxTouchPoints: 5 })).toBe("ios");
    expect(detectOs({ userAgent: ua.mac, maxTouchPoints: 0 })).toBe("macos");
  });

  it("неизвестное и ChromeOS — null", () => {
    expect(
      detectOs({ userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)" }),
    ).toBeNull();
    expect(detectOs({ userAgent: "curl/8.0" })).toBeNull();
    expect(detectOs({ userAgent: "" })).toBeNull();
  });

  it("userAgentData.platform главнее User-Agent", () => {
    expect(
      detectOs({ userAgent: ua.linux, userAgentData: { platform: "Windows" } }),
    ).toBe("windows");
    expect(
      detectOs({ userAgent: "", userAgentData: { platform: "macOS" } }),
    ).toBe("macos");
    expect(
      detectOs({ userAgent: "", userAgentData: { platform: "Linux" } }),
    ).toBe("linux");
    expect(
      detectOs({
        userAgent: ua.windows,
        userAgentData: { platform: "Android" },
      }),
    ).toBe("android");
    expect(
      detectOs({
        userAgent: ua.windows,
        userAgentData: { platform: "Chrome OS" },
      }),
    ).toBeNull();
  });

  it("без аргумента смотрит в navigator", () => {
    // User-Agent у happy-dom зависит от машины («X11; Darwin»/«X11; Linux»), поэтому задаём свой
    const original = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    const proto = Object.getPrototypeOf(navigator) as object;
    const inherited = Object.getOwnPropertyDescriptor(proto, "userAgent");
    const setAgent = (value: string) =>
      Object.defineProperty(navigator, "userAgent", {
        value,
        configurable: true,
      });
    try {
      setAgent(ua.windows);
      expect(detectOs()).toBe("windows");
      setAgent("curl/8.0");
      expect(detectOs()).toBeNull();
    } finally {
      if (original !== undefined)
        Object.defineProperty(navigator, "userAgent", original);
      else Reflect.deleteProperty(navigator, "userAgent");
      expect(Object.getOwnPropertyDescriptor(proto, "userAgent")).toEqual(
        inherited,
      );
    }
  });
});

const manifest = {
  version: "0.1.0",
  notes: "Первая версия",
  pub_date: "2026-11-16T12:00:00Z",
  platforms: {
    "darwin-aarch64": {
      signature: "s",
      url: "/download/desktop/0.1.0/m.app.tar.gz",
    },
    "darwin-x86_64": {
      signature: "s",
      url: "/download/desktop/0.1.0/m.app.tar.gz",
    },
    "windows-x86_64": {
      signature: "s",
      url: "/download/desktop/0.1.0/w-setup.exe",
    },
    "linux-x86_64": {
      signature: "s",
      url: "/download/desktop/0.1.0/l.AppImage",
    },
  },
  downloads: {
    macos: { url: "/download/desktop/0.1.0/m.dmg", size: 95 * 1024 * 1024 },
    windows: {
      url: "/download/desktop/0.1.0/w-setup.exe",
      size: 80 * 1024 * 1024,
    },
    android: {
      url: "/download/desktop/0.1.0/a_arm64.apk",
      size: 15 * 1024 * 1024,
    },
  },
};

describe("parseRelease", () => {
  it("берёт установщики из downloads, остальное — из platforms updater", () => {
    const release = parseRelease(manifest);
    expect(release?.version).toBe("0.1.0");
    expect(release?.downloads.macos).toEqual({
      url: "/download/desktop/0.1.0/m.dmg",
      size: 95 * 1024 * 1024,
    });
    expect(release?.downloads.windows?.url).toBe(
      "/download/desktop/0.1.0/w-setup.exe",
    );
    expect(release?.downloads.linux).toEqual({
      url: "/download/desktop/0.1.0/l.AppImage",
    });
    expect(release?.downloads.android).toEqual({
      url: "/download/desktop/0.1.0/a_arm64.apk",
      size: 15 * 1024 * 1024,
    });
  });

  it("без downloads macOS ведёт на архив updater", () => {
    const { downloads: _, ...plain } = manifest;
    expect(parseRelease(plain)?.downloads.macos?.url).toBe(
      "/download/desktop/0.1.0/m.app.tar.gz",
    );
  });

  it("мусор и чужие схемы ссылок — не релиз и не ссылка", () => {
    expect(parseRelease(null)).toBeNull();
    expect(parseRelease("x")).toBeNull();
    expect(parseRelease({})).toBeNull();
    expect(parseRelease({ version: 1, platforms: {} })).toBeNull();
    expect(
      parseRelease({
        version: "1.0.0",
        platforms: {},
        downloads: {
          windows: { url: "javascript:alert(1)" },
          linux: {
            url: "https://game.brofrong.ru/download/desktop/1.0.0/l.AppImage",
          },
        },
      })?.downloads,
    ).toEqual({
      linux: {
        url: "https://game.brofrong.ru/download/desktop/1.0.0/l.AppImage",
      },
    });
  });
});

const release = parseRelease(manifest) as Release;

const renderContent = (
  state: Parameters<typeof DownloadContent>[0]["state"],
  os: VisitorOs | null,
) =>
  render(
    <RouterProvider
      router={testRouter(<DownloadContent state={state} os={os} />)}
    />,
  );

const heading = () => screen.findByRole("heading", { level: 1 });
const row = (name: string) => {
  const item = screen.getByRole("heading", { level: 3, name }).closest("li");
  if (item === null) throw new Error(`нет строки ${name}`);
  return within(item);
};

describe("DownloadContent", () => {
  it.each([
    ["windows", "для Windows", "/w-setup.exe", "80 МБ", "window"],
    ["macos", "для macOS", "/m.dmg", "95 МБ", "mac"],
    ["android", "для Android", "/a_arm64.apk", "15 МБ", "phone"],
  ] as const)(
    "%s: своя кнопка, вес, версия и устройство",
    async (os, title, file, size, device) => {
      const { container } = renderContent({ kind: "ready", release }, os);
      expect((await heading()).textContent).toContain(title);
      const main = screen.getByRole("link", { name: `Скачать ${title}` });
      expect(main.getAttribute("href")).toBe(`/download/desktop/0.1.0${file}`);
      expect(screen.getByText(new RegExp(`весит ${size}`))).toBeTruthy();
      expect(screen.getByText(/версия 0\.1\.0/)).toBeTruthy();
      expect(container.querySelector(`[data-device="${device}"]`)).toBeTruthy();
    },
  );

  it("ниже — все версии, своя помечена", async () => {
    renderContent({ kind: "ready", release }, "macos");
    await heading();
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["Windows", "macOS", "Android", "Linux", "iPhone и iPad"]);
    expect(row("macOS").getByText(/твоя система/)).toBeTruthy();
    expect(row("Windows").queryByText(/твоя система/)).toBeNull();
    expect(
      row("Windows").getByRole("link", { name: /Скачать/ }).textContent,
    ).toContain("80 МБ");
  });

  it("Linux и iPhone — в браузер, хотя файл Linux в манифесте есть", async () => {
    renderContent({ kind: "ready", release }, "linux");
    await heading();
    for (const name of ["Linux", "iPhone и iPad"]) {
      const link = row(name).getByRole("link");
      expect(link.getAttribute("href")).toBe("/app");
    }
    expect(document.querySelector('a[href$=".AppImage"]')).toBeNull();
    // и на первом экране тоже
    expect(
      screen
        .getByRole("link", { name: "Играть в браузере" })
        .getAttribute("href"),
    ).toBe("/app");
  });

  it("шаги установки — только после нажатия и рядом с нажатой кнопкой", async () => {
    renderContent({ kind: "ready", release }, "windows");
    await heading();
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Скачать для Windows" }));
    expect(screen.getByRole("status").textContent).toContain(
      "Выполнить в любом случае",
    );
    expect(screen.getByText("Скачивается")).toBeTruthy();

    fireEvent.click(row("Android").getByRole("link", { name: /Скачать/ }));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(row("Android").getByRole("status").textContent).toContain(
      "Разреши браузеру",
    );
  });

  it("QR-код для Android — на компьютере, а не на самом телефоне", async () => {
    const desktop = renderContent({ kind: "ready", release }, "windows");
    expect(
      await screen.findByRole("img", { name: "QR-код страницы загрузки" }),
    ).toBeTruthy();
    desktop.unmount();
    renderContent({ kind: "ready", release }, "android");
    await heading();
    // код рисуется асинхронно: даём ему шанс появиться
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("img", { name: /QR/ })).toBeNull();
  });

  it("система не определилась — выбор из списка", async () => {
    renderContent({ kind: "ready", release }, null);
    await heading();
    expect(screen.getByText(/Выбери свою систему/)).toBeTruthy();
    expect(screen.queryByText(/твоя система/)).toBeNull();
    expect(row("Android").getByRole("link", { name: /Скачать/ })).toBeTruthy();
  });

  it("файла этой системы нет — «Скоро» в списке и игра в браузере", async () => {
    const { android: _, ...downloads } = release.downloads;
    renderContent(
      { kind: "ready", release: { ...release, downloads } },
      "android",
    );
    await heading();
    expect(row("Android").getByText("Скоро")).toBeTruthy();
    expect(screen.getByText(/скоро появится/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Играть в браузере" }),
    ).toBeTruthy();
    expect(row("Windows").getByRole("link", { name: /Скачать/ })).toBeTruthy();
  });

  it("файл без размера всё равно скачивается", async () => {
    renderContent(
      {
        kind: "ready",
        release: {
          version: "0.1.0",
          downloads: { windows: { url: "/w.exe" } },
        },
      },
      "windows",
    );
    await heading();
    expect(
      screen
        .getByRole("link", { name: "Скачать для Windows" })
        .getAttribute("href"),
    ).toBe("/w.exe");
    expect(screen.queryByText(/скоро появится/)).toBeNull();
  });

  it("манифеста нет — «Скоро», а не ошибка", async () => {
    renderContent({ kind: "missing" }, "windows");
    await heading();
    expect(screen.getAllByText("Скоро")).toHaveLength(3);
    expect(screen.queryByRole("link", { name: /Скачать/ })).toBeNull();
  });

  it("пока грузится — ни ссылок на файлы, ни «Скоро»", async () => {
    renderContent({ kind: "loading" }, "windows");
    await heading();
    expect(screen.queryByText("Скоро")).toBeNull();
    expect(screen.queryByText(/скоро появится/)).toBeNull();
    expect(screen.queryByRole("link", { name: /Скачать/ })).toBeNull();
  });
});

describe("DownloadPage", () => {
  const fetchSpy = spyOn(globalThis, "fetch");
  afterEach(() => fetchSpy.mockReset());

  it("читает /download/desktop/latest.json и даёт ссылки на файлы", async () => {
    fetchSpy.mockImplementation(
      (async () =>
        new Response(JSON.stringify(manifest), {
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    );
    render(<RouterProvider router={testRouter(<DownloadPage />)} />);
    expect(
      (
        await screen.findByRole("link", { name: "Скачать файл для Android" })
      ).getAttribute("href"),
    ).toBe("/download/desktop/0.1.0/a_arm64.apk");
    const url = String(fetchSpy.mock.calls[0]?.[0]);
    expect(url).toBe("/download/desktop/latest.json");
  });

  it("404 от сервера — «Скоро»", async () => {
    fetchSpy.mockImplementation(
      (async () =>
        new Response("Not found", { status: 404 })) as unknown as typeof fetch,
    );
    render(<RouterProvider router={testRouter(<DownloadPage />)} />);
    expect((await screen.findAllByText("Скоро")).length).toBe(3);
  });

  it("сеть упала или не JSON — тоже «Скоро»", async () => {
    fetchSpy.mockImplementation((async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch);
    const first = render(
      <RouterProvider router={testRouter(<DownloadPage />)} />,
    );
    expect((await screen.findAllByText("Скоро")).length).toBe(3);
    first.unmount();

    fetchSpy.mockImplementation(
      (async () => new Response("<html>spa</html>")) as unknown as typeof fetch,
    );
    render(<RouterProvider router={testRouter(<DownloadPage />)} />);
    expect((await screen.findAllByText("Скоро")).length).toBe(3);
  });
});

describe("ссылка «Скачать приложение»", () => {
  afterEach(() => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  });

  it("в браузере ведёт на /download", async () => {
    render(<RouterProvider router={testRouter(<DownloadLink />)} />);
    const link = await screen.findByRole("link", {
      name: "Скачать приложение",
    });
    expect(link.getAttribute("href")).toBe("/download");
  });

  it("в приложении её нет", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => {} } });
    render(<RouterProvider router={testRouter(<DownloadLink />)} />);
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "Скачать приложение" }),
      ).toBeNull(),
    );
  });

  it("есть в подвале лендинга", async () => {
    render(<RouterProvider router={testRouter(<LandingFooter />)} />);
    const link = await screen.findByRole("link", {
      name: "Скачать приложение",
    });
    expect(link.getAttribute("href")).toBe("/download");
  });

  it("в подвале лендинга в приложении её нет", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => {} } });
    render(<RouterProvider router={testRouter(<LandingFooter />)} />);
    await screen.findByText(/торговой маркой Valve/);
    expect(
      screen.queryByRole("link", { name: "Скачать приложение" }),
    ).toBeNull();
  });
});
