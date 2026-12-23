// Кнопка Steam и тариф в шапке «Моих игр»; Epic и сборка шапки — в `myGamesPage.test.tsx`.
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
  type LibraryEntry,
  OWN_APP_ID_MIN,
  type PlayerPlan,
} from "@cg/rpc";
import { RouterProvider } from "@tanstack/react-router";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type * as React from "react";
import { toast } from "sonner";
import { SteamButton } from "../../../src/features/library/AccountButtons";
import { PlanButton } from "../../../src/features/plans";
import { testRouter } from "../../router";

// Шпион, а не `mock.module("sonner")`: подмена модуля живёт весь прогон `bun test`.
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

const entry = (appId: number, ready: boolean): LibraryEntry => ({
  appId,
  name: `Game ${appId}`,
  playtimeMinutes: 0,
  protonTier: "pending",
  coverUrl: "https://example.com/c.jpg",
  cloud: ready ? { _tag: "Ready" } : { _tag: "Missing" },
  lastPlayedAt: null,
});

const show = (element: React.ReactNode) =>
  render(<RouterProvider router={testRouter(element)} />);

function showSteam(
  patch: Partial<React.ComponentProps<typeof SteamButton>> = {},
) {
  show(
    <SteamButton
      user={user}
      entries={[]}
      syncedAt={null}
      onRefresh={() => {}}
      refreshing={false}
      onConnected={() => {}}
      {...patch}
    />,
  );
}

async function openSteam() {
  fireEvent.click(await screen.findByRole("button", { name: /^Steam/ }));
  return within(screen.getByRole("dialog", { name: "Steam" }));
}

const stat = (card: ReturnType<typeof within>, label: string) =>
  card.getByText(label).nextElementSibling?.textContent;

function clipboard(writeText: () => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
}

describe("SteamButton", () => {
  it("не привязан — вход по QR, после него onConnected", async () => {
    const onConnected = mock(() => {});
    showSteam({
      user: { ...user, steamId: null },
      onConnected,
      QrLogin: ({ onDone }) => (
        <button type="button" onClick={onDone}>
          готово (фейк)
        </button>
      ),
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Подключить Steam" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "готово (фейк)" }));
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it("на кнопке и в карточке — только игры Steam, без своих", async () => {
    showSteam({
      entries: [
        entry(1, true),
        entry(2, false),
        entry(3, false),
        entry(OWN_APP_ID_MIN + 1, true),
      ],
      syncedAt: "2026-10-23T09:55:00.000Z",
    });
    const button = await screen.findByRole("button", { name: /^Steam/ });
    expect(button.textContent).toBe("Steam3");
    const card = await openSteam();
    expect(stat(card, "игр")).toBe("3");
    expect(stat(card, "готовы")).toBe("1");
    expect(stat(card, "обновлено")).not.toBe("—");
    expect(
      card
        .getByRole("link", { name: "Управлять в профиле" })
        .getAttribute("href"),
    ).toBe("/app/profile");
  });

  it("игры закрыты настройками Steam — видно по кнопке, в карточке без нулей", async () => {
    showSteam({ entries: null, isPrivate: true });
    const button = await screen.findByRole("button", {
      name: "Steam: игры скрыты",
    });
    expect(button.className).toContain("ring-[#ffd166]");
    const card = await openSteam();
    expect(screen.queryByText("0")).toBeNull();
    expect(stat(card, "игр")).toBe("—");
  });

  it("«Обновить библиотеку» вызывает onRefresh", async () => {
    const onRefresh = mock(() => {});
    showSteam({ onRefresh });
    fireEvent.click(
      (await openSteam()).getByRole("button", { name: "Обновить библиотеку" }),
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("пока библиотека обновляется, кнопка выключена", async () => {
    showSteam({ refreshing: true });
    const refresh = (await openSteam()).getByRole("button", {
      name: "Обновить библиотеку",
    }) as HTMLButtonElement;
    expect(refresh.disabled).toBe(true);
  });

  it("копирует Steam ID", async () => {
    const writeText = mock(() => Promise.resolve());
    clipboard(writeText);
    showSteam();
    fireEvent.click(
      (await openSteam()).getByRole("button", { name: "Скопировать Steam ID" }),
    );
    expect(writeText).toHaveBeenCalledWith("76561198020550802");
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Скопировано"),
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("не скопировалось — ошибка", async () => {
    clipboard(() => Promise.reject(new Error("denied")));
    showSteam();
    fireEvent.click(
      (await openSteam()).getByRole("button", { name: "Скопировать Steam ID" }),
    );
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Не удалось скопировать"),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

describe("PlanButton", () => {
  const plan = (remainingMinutes: number | null): PlayerPlan => ({
    tariff: {
      id: "t1",
      name: "Игрок",
      priceRub: null,
      queuePriority: 0,
      monthlyMinutes: 2400,
      rollover: false,
      maxResolution: "1440p",
      maxBitrateMbps: 40,
      maxSessionMinutes: null,
    },
    remainingMinutes,
    grantEndsAt: null,
    nextRefillAt: "2027-01-14T09:00:00.000Z",
    tariffs: [],
    hourPacks: [],
  });

  it("остаток на кнопке, тариф и пополнение в карточке", async () => {
    show(<PlanButton plan={plan(760)} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Осталось 12 ч 40 мин" }),
    );
    const card = within(screen.getByRole("dialog", { name: "Тариф" }));
    expect(card.getByText("Игрок")).toBeTruthy();
    expect(card.getByText("пополнение 14 января")).toBeTruthy();
    expect(
      card.getByRole("link", { name: "Докупить" }).getAttribute("href"),
    ).toBe("/app/plans");
  });

  it("безлимит — название тарифа", async () => {
    show(<PlanButton plan={plan(null)} />);
    expect(await screen.findByRole("button", { name: "Игрок" })).toBeTruthy();
  });

  it("время закончилось — кнопка жёлтая", async () => {
    show(<PlanButton plan={plan(0)} />);
    const button = await screen.findByRole("button", {
      name: "Осталось 0 мин",
    });
    expect(button.className).toContain("ring-[#ffd166]");
  });
});
