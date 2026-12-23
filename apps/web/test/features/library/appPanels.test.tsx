// Правая колонка `/app`: панели Steam/Время/активная сессия/установки/«Скоро».
// Рендерим компоненты напрямую с пропсами (без атомов) — композицию в `aside`/`sticky`
// проверяет `myGamesPage.test.tsx`. `Link` внутри (`TimePanel`) требует `RouterProvider`.
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import {
  type CurrentUserShape,
  OWN_APP_ID_MIN,
  type SessionView,
  type TimeSummary,
} from "@cg/rpc";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RouterProvider } from "@tanstack/react-router";
import { toast } from "sonner";
import { ActiveSessionPanel } from "../../../src/features/library/ActiveSessionPanel";
import { ComingSoonPanel } from "../../../src/features/library/ComingSoonPanel";
import { InstallsPanel } from "../../../src/features/library/InstallsPanel";
import { SteamPanel } from "../../../src/features/library/SteamPanel";
import { TimePanel } from "../../../src/features/plans/TimePanel";
import { testRouter } from "../../router";

// Шпион на настоящий `toast` из "sonner", а не `mock.module("sonner")`: подмена модуля
// живёт весь прогон `bun test` и ломает файлы после этого (`toaster.test.tsx` получает
// заглушку `Toaster`; порядок файлов на Linux в CI другой, чем на macOS).
const toastSuccess = spyOn(toast, "success").mockImplementation(() => "");
const toastError = spyOn(toast, "error").mockImplementation(() => "");

afterAll(() => {
  toastSuccess.mockRestore();
  toastError.mockRestore();
});

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
});

const user: CurrentUserShape = {
  id: "u1",
  name: "Brofrong",
  image: null,
  role: "player",
  steamId: "76561198020550802",
  email: null,
  emailVerified: false,
};

const session = (patch: Partial<SessionView> = {}): SessionView => ({
  id: "s1",
  appId: 1086940,
  gameName: "Baldur's Gate 3",
  state: "playing",
  streamReady: true,
  failReason: null,
  idleDeadline: null,
  installPercent: null,
  stage: null,
  installStage: null,
  hadInstall: false,
  timing: null,
  playedSeconds: 3600,
  previousPlayedAt: null,
  createdAt: "2026-10-23T10:00:00.000Z",
  queue: null,
  limit: null,
  stopRequested: false,
  installExpected: false,
  streamToken: null,
  steamDialog: null,
  ...patch,
});

describe("SteamPanel", () => {
  // `SteamPanel` не рендерит `Link` — в отличие от `TimePanel`, рендерим его без
  // `RouterProvider` и запрашиваем синхронно (`getBy*`, не `findBy*`).
  it("shows a connect button when the user has no Steam linked", () => {
    render(
      <SteamPanel
        user={{ ...user, steamId: null }}
        view={undefined}
        onRefresh={() => {}}
        refreshing={false}
        onConnected={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Подключить Steam" }),
    ).toBeTruthy();
    expect(screen.queryByText("Привязан")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Обновить библиотеку" }),
    ).toBeNull();
  });

  it("opens the QR login and calls onConnected when done", () => {
    const onConnected = mock(() => {});
    const QrLogin = ({
      title,
      onDone: fire,
    }: {
      title: string;
      onDone: () => void;
    }) => (
      <div>
        <p>{title}</p>
        <button type="button" onClick={fire}>
          готово (фейк)
        </button>
      </div>
    );
    render(
      <SteamPanel
        user={{ ...user, steamId: null }}
        view={undefined}
        onRefresh={() => {}}
        refreshing={false}
        onConnected={onConnected}
        QrLogin={QrLogin}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Подключить Steam" }));
    expect(screen.getAllByText("Подключите Steam").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "готово (фейк)" }));
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it("shows stats, the refresh button and copies the Steam ID", async () => {
    const writeText = mock(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const onRefresh = mock(() => {});

    render(
      <SteamPanel
        user={user}
        view={{
          _tag: "Ready",
          entries: [
            {
              appId: 1,
              name: "Hades",
              playtimeMinutes: 10,
              protonTier: "pending",
              coverUrl: "https://example.com/1.jpg",
              cloud: { _tag: "Ready" },
              lastPlayedAt: null,
            },
            {
              appId: 2,
              name: "Elden Ring",
              playtimeMinutes: 10,
              protonTier: "pending",
              coverUrl: "https://example.com/2.jpg",
              cloud: { _tag: "Missing" },
              lastPlayedAt: null,
            },
          ],
          syncedAt: "2026-10-23T09:55:00.000Z",
          steamProfile: true,
        }}
        onRefresh={onRefresh}
        refreshing={false}
        onConnected={() => {}}
      />,
    );

    expect(screen.getByText("Привязан")).toBeTruthy();
    expect(screen.getByText("76561198020550802")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
    const refreshButton = screen.getByRole("button", {
      name: "Обновить библиотеку",
    });
    expect(refreshButton).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Скопировать Steam ID" }),
    );
    expect(writeText).toHaveBeenCalledWith("76561198020550802");
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Скопировано"),
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("counts Steam games only, not own games", () => {
    const entry = (appId: number, ready: boolean) => ({
      appId,
      name: `Game ${appId}`,
      playtimeMinutes: 0,
      protonTier: "pending" as const,
      coverUrl: "https://example.com/c.jpg",
      cloud: ready ? { _tag: "Ready" as const } : { _tag: "Missing" as const },
      lastPlayedAt: null,
    });
    render(
      <SteamPanel
        user={user}
        view={{
          _tag: "Ready",
          // 3 игры Steam (готова одна) и 2 свои (обе «готовы»).
          entries: [
            entry(1, true),
            entry(2, false),
            entry(3, false),
            entry(OWN_APP_ID_MIN + 1, true),
            entry(OWN_APP_ID_MIN + 2, true),
          ],
          syncedAt: "2026-10-23T09:55:00.000Z",
          steamProfile: true,
        }}
        onRefresh={() => {}}
        refreshing={false}
        onConnected={() => {}}
      />,
    );
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.queryByText("5")).toBeNull();
  });

  it("shows an error toast and no success toast when the copy fails", async () => {
    const writeText = mock(() => Promise.reject(new Error("denied")));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <SteamPanel
        user={user}
        view={{
          _tag: "Ready",
          entries: [],
          syncedAt: null,
          steamProfile: true,
        }}
        onRefresh={() => {}}
        refreshing={false}
        onConnected={() => {}}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Скопировать Steam ID" }),
    );
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Не удалось скопировать"),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("disables the refresh button while refreshing", () => {
    render(
      <SteamPanel
        user={user}
        view={{
          _tag: "Ready",
          entries: [],
          syncedAt: null,
          steamProfile: true,
        }}
        onRefresh={() => {}}
        refreshing={true}
        onConnected={() => {}}
      />,
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Обновить библиотеку",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

describe("TimePanel", () => {
  // `TimePanel` рендерит `Link` — нужен `RouterProvider`, который резолвит первый
  // матч асинхронно (как в `appShell.test.tsx`): первый запрос — `findBy*`.
  it("shows an empty-month message without data", async () => {
    render(
      <RouterProvider router={testRouter(<TimePanel summary={undefined} />)} />,
    );
    expect(
      await screen.findByText("Ты ещё не играл в этом месяце"),
    ).toBeTruthy();
  });

  it("shows the total and top games in H:MM", async () => {
    const summary: TimeSummary = {
      month: "2026-10",
      totalMinutes: 897,
      previousMinutes: 0,
      sessionCount: 5,
      byGame: [
        {
          appId: 1086940,
          name: "Baldur's Gate 3",
          minutes: 460,
          coverUrl: "",
          playable: true,
        },
        {
          appId: 1245620,
          name: "Elden Ring",
          minutes: 312,
          coverUrl: "",
          playable: true,
        },
        {
          appId: 1145360,
          name: "Hades",
          minutes: 125,
          coverUrl: "",
          playable: true,
        },
      ],
      sessions: [],
    };
    render(
      <RouterProvider router={testRouter(<TimePanel summary={summary} />)} />,
    );
    expect(await screen.findByText("14 ч 57 м")).toBeTruthy();
    expect(screen.getByText("Baldur's Gate 3")).toBeTruthy();
    expect(screen.getByText("7:40")).toBeTruthy();
    expect(screen.getByText("Elden Ring")).toBeTruthy();
    expect(screen.getByText("5:12")).toBeTruthy();
    expect(screen.getByText("Hades")).toBeTruthy();
    expect(screen.getByText("2:05")).toBeTruthy();
    const link = screen.getByRole("link", { name: "подробнее →" });
    expect(link.getAttribute("href")).toBe("/app/time");
  });
});

describe("ActiveSessionPanel", () => {
  it("shows the install percent while installing", () => {
    render(
      <ActiveSessionPanel
        session={session({ state: "installing", installPercent: 63 })}
        onResume={() => {}}
      />,
    );
    expect(screen.getByText("устанавливается 63 %")).toBeTruthy();
  });

  it("hides the components percent: it is not the game's", () => {
    render(
      <ActiveSessionPanel
        session={session({
          state: "installing",
          installStage: "components",
          installPercent: 80,
        })}
        onResume={() => {}}
      />,
    );
    expect(screen.getByText("устанавливается")).toBeTruthy();
  });

  it("shows the generic label without a known percent", () => {
    render(
      <ActiveSessionPanel
        session={session({ state: "installing", installPercent: null })}
        onResume={() => {}}
      />,
    );
    expect(screen.getByText("устанавливается")).toBeTruthy();
  });

  it("calls onResume and shows the full label by default", () => {
    const onResume = mock(() => {});
    render(
      <ActiveSessionPanel
        session={session({ state: "playing" })}
        onResume={onResume}
      />,
    );
    expect(screen.getByText("играет")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Вернуться в игру" }));
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it("shows the short label when compact", () => {
    render(
      <ActiveSessionPanel
        session={session({ state: "queued" })}
        onResume={() => {}}
        compact
      />,
    );
    expect(screen.getByText("● в очереди")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Вернуться" })).toBeTruthy();
  });

  it("finishing session shows завершается… and no resume button", () => {
    const finishingCases = [
      session({ state: "playing", stopRequested: true }),
      session({ state: "stopping" }),
    ];
    for (const finishing of finishingCases) {
      const full = render(
        <ActiveSessionPanel session={finishing} onResume={() => {}} />,
      );
      expect(screen.getByText("завершается…")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Вернуться в игру" }),
      ).toBeNull();
      full.unmount();

      const compact = render(
        <ActiveSessionPanel session={finishing} onResume={() => {}} compact />,
      );
      expect(screen.getByText("завершается…")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Вернуться" })).toBeNull();
      compact.unmount();
    }
  });

  it("renders nothing for a terminal session", () => {
    const { container } = render(
      <ActiveSessionPanel
        session={session({ state: "ended" })}
        onResume={() => {}}
      />,
    );
    expect(container.innerHTML).toBe("");
  });
});

describe("InstallsPanel", () => {
  it("renders nothing when the session is not installing", () => {
    const { container } = render(
      <InstallsPanel session={session({ state: "playing" })} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("shows the game name and percent while installing", () => {
    render(
      <InstallsPanel
        session={session({ state: "installing", installPercent: 63 })}
      />,
    );
    expect(screen.getByText("Baldur's Gate 3")).toBeTruthy();
    expect(screen.getByText("63 %")).toBeTruthy();
  });

  it("shows an ellipsis while Steam installs its components", () => {
    render(
      <InstallsPanel
        session={session({
          state: "installing",
          installStage: "components",
          installPercent: 80,
        })}
      />,
    );
    expect(screen.getByText("…")).toBeTruthy();
  });

  it("shows an ellipsis when the percent is not known yet", () => {
    render(
      <InstallsPanel
        session={session({ state: "installing", installPercent: null })}
      />,
    );
    expect(screen.getByText("…")).toBeTruthy();
  });
});

describe("ComingSoonPanel", () => {
  it("shows the name and a Скоро badge, hidden below md", () => {
    render(<ComingSoonPanel name="Epic Games" />);
    expect(screen.getByText("Epic Games")).toBeTruthy();
    expect(screen.getByText("Скоро")).toBeTruthy();
    const section = screen.getByText("Epic Games").closest("section");
    expect(section?.className).toContain("hidden");
    expect(section?.className).toContain("md:block");
  });
});
