// `spyOn` на реальный модуль `src/features/auth/client.ts`, а не `mock.module`: тот глобален
// на весь прогон `bun test` и ломает другие файлы (см. `login.test.tsx`).
import { describe, expect, it, mock, spyOn } from "bun:test";
import type { AuthProviders, CurrentUserShape } from "@cg/rpc";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RouterProvider } from "@tanstack/react-router";
import { Exit } from "effect";
import type * as React from "react";
import { toast } from "sonner";
import * as auth from "../../../src/features/auth/client";
import { AppHeader } from "../../../src/features/auth/AppHeader";
import { AccountSummary } from "../../../src/features/account/AccountSummary";
import { GameStores } from "../../../src/features/account/GameStores";
import { EmailSection } from "../../../src/features/account/EmailSection";
import {
  type LinkedAccount,
  LoginMethods,
} from "../../../src/features/account/LoginMethods";
import { reportEpicFailure } from "../../../src/features/account/epicErrors";
import {
  handleLink,
  handleUnlink,
} from "../../../src/features/account/linking";
import { testRouter } from "../../router";

const providers: AuthProviders = {
  google: true,
  yandex: true,
  pocketId: true,
  telegram: true,
};

const user: CurrentUserShape = {
  id: "u1",
  name: "Gamer",
  image: null,
  role: "player",
  steamId: "7656",
  email: null,
  emailVerified: false,
};

const accounts: ReadonlyArray<LinkedAccount> = [
  { id: "acc-google", providerId: "google", accountId: "g1" },
  { id: "acc-steam", providerId: "steam", accountId: "7656" },
];

const noop = () => {};

const renderMethods = (
  patch: Partial<React.ComponentProps<typeof LoginMethods>> = {},
) =>
  render(
    <LoginMethods
      user={user}
      accounts={accounts}
      providers={providers}
      onLink={noop}
      onUnlink={noop}
      busy={null}
      {...patch}
    />,
  );

const renderStores = (
  patch: Partial<React.ComponentProps<typeof GameStores>> = {},
) =>
  render(
    <GameStores
      user={user}
      accounts={accounts}
      busy={null}
      onSteamUnlink={noop}
      onSteamDone={noop}
      onEpicUnlink={noop}
      onEpicRefresh={noop}
      EpicLogin={() => null}
      {...patch}
    />,
  );

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });

describe("LoginMethods", () => {
  it("lists login methods without Steam", () => {
    renderMethods();
    expect(button("Отвязать Google")).toBeTruthy();
    expect(button("Привязать Яндекс")).toBeTruthy();
    expect(button("Привязать Telegram")).toBeTruthy();
    expect(screen.getAllByText("привязан")).toHaveLength(1);
    expect(screen.queryByText("Steam")).toBeNull();
  });

  it("hides providers not configured on the server", () => {
    renderMethods({ accounts: [], providers: { ...providers, yandex: false } });
    expect(screen.queryByText("Яндекс")).toBeNull();
    expect(button("Привязать Google")).toBeTruthy();
    expect(button("Привязать Pocket ID")).toBeTruthy();
  });

  it("keeps a linked provider that is off on this domain, with unlink only", () => {
    const onUnlink = mock((_a: LinkedAccount) => {});
    renderMethods({
      accounts: [
        { id: "acc-tg", providerId: "telegram", accountId: "t1" },
        ...accounts,
      ],
      providers: { ...providers, telegram: false },
      onUnlink,
    });
    expect(
      screen.queryByRole("button", { name: "Привязать Telegram" }),
    ).toBeNull();
    fireEvent.click(button("Отвязать Telegram"));
    expect(onUnlink).toHaveBeenCalledWith(
      expect.objectContaining({ id: "acc-tg" }),
    );
  });

  it("last login method cannot be unlinked", () => {
    renderMethods();
    expect(button("Отвязать Google").disabled).toBe(true);
    expect(screen.getByText("Это единственный способ входа")).toBeTruthy();
  });

  it("telegram link goes through linkSocial like other OAuth providers", async () => {
    const linkProvider = spyOn(auth, "linkProvider").mockImplementation(
      () => Promise.resolve() as never,
    );
    await handleLink("telegram");
    expect(linkProvider).toHaveBeenCalledWith("telegram");
    linkProvider.mockRestore();
  });
});

describe("GameStores", () => {
  it("unlink calls the client and reloads", async () => {
    const unlinkProvider = spyOn(auth, "unlinkProvider").mockResolvedValue({
      error: null,
    });
    const reloadAccounts = mock(() => {});
    const reloadMe = mock(() => {});
    renderStores({
      onSteamUnlink: (a) => void handleUnlink(a, { reloadAccounts, reloadMe }),
    });
    expect(screen.getByText("SteamID 7656")).toBeTruthy();
    fireEvent.click(button("Отключить Steam"));
    await waitFor(() =>
      // Better Auth `/unlink-account` ищет ряд по `account.id`, не по id у провайдера.
      expect(unlinkProvider).toHaveBeenCalledWith("acc-steam"),
    );
    expect(reloadAccounts).toHaveBeenCalledTimes(1);
    expect(reloadMe).toHaveBeenCalledTimes(1);
    unlinkProvider.mockRestore();
  });

  it("steam link opens the QR login", () => {
    const linkSteam = spyOn(auth, "linkSteam").mockResolvedValue(
      undefined as never,
    );
    const onSteamDone = mock(() => {});
    const QrLogin = ({
      title,
      onDone,
    }: {
      title: string;
      onDone: () => void;
    }) => (
      <div>
        <p>{title}</p>
        <button onClick={onDone}>готово (фейк)</button>
      </div>
    );
    renderStores({ accounts: [], onSteamDone, QrLogin });
    fireEvent.click(button("Подключить Steam"));
    expect(screen.getByText("Подключите Steam")).toBeTruthy();
    expect(linkSteam).not.toHaveBeenCalled();

    fireEvent.click(button("готово (фейк)"));
    expect(onSteamDone).toHaveBeenCalledTimes(1);
    linkSteam.mockRestore();
  });
});

describe("reportEpicFailure", () => {
  it("success does not show a toast", () => {
    const toastError = spyOn(toast, "error").mockImplementation(
      () => "" as never,
    );
    reportEpicFailure(Exit.succeed(undefined), "запасное");
    expect(toastError).not.toHaveBeenCalled();
    toastError.mockRestore();
  });

  it("EpicNotLinked shows «Epic Games не подключён»", () => {
    const toastError = spyOn(toast, "error").mockImplementation(
      () => "" as never,
    );
    reportEpicFailure(
      Exit.fail({ _tag: "EpicNotLinked" } as const),
      "запасное",
    );
    expect(toastError).toHaveBeenCalledWith("Epic Games не подключён");
    toastError.mockRestore();
  });

  it("EpicDisabled shows «Магазин Epic Games выключен»", () => {
    const toastError = spyOn(toast, "error").mockImplementation(
      () => "" as never,
    );
    reportEpicFailure(Exit.fail({ _tag: "EpicDisabled" } as const), "запасное");
    expect(toastError).toHaveBeenCalledWith("Магазин Epic Games выключен");
    toastError.mockRestore();
  });

  it("a network/other failure falls back to the given message", () => {
    const toastError = spyOn(toast, "error").mockImplementation(
      () => "" as never,
    );
    reportEpicFailure(
      Exit.fail({ _tag: "RpcClientError" } as const),
      "Не удалось отключить Epic Games",
    );
    expect(toastError).toHaveBeenCalledWith("Не удалось отключить Epic Games");
    toastError.mockRestore();
  });
});

describe("EmailSection", () => {
  it("email section adds an address with a code", async () => {
    const requestEmailChange = spyOn(
      auth,
      "requestEmailChange",
    ).mockResolvedValue({ data: null, error: null } as never);
    const confirmEmailChange = spyOn(
      auth,
      "confirmEmailChange",
    ).mockResolvedValue({ data: null, error: null } as never);
    const onChanged = mock(() => {});

    render(<EmailSection user={user} onChanged={onChanged} />);
    expect(screen.getByText("Почта не добавлена")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Добавить почту" }));
    fireEvent.change(screen.getByLabelText("Новая почта"), {
      target: { value: "new@gmail.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Отправить код" }));
    await waitFor(() =>
      expect(requestEmailChange).toHaveBeenCalledWith("new@gmail.com"),
    );

    const codeInput = await screen.findByLabelText("Код из письма");
    fireEvent.change(codeInput, { target: { value: "123456" } });
    await waitFor(() =>
      expect(confirmEmailChange).toHaveBeenCalledWith(
        "new@gmail.com",
        "123456",
      ),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));

    requestEmailChange.mockRestore();
    confirmEmailChange.mockRestore();
  });
});

describe("AppHeader", () => {
  it("header links the avatar to /app/profile with an accessible name", async () => {
    render(<RouterProvider router={testRouter(<AppHeader user={user} />)} />);
    const link = await screen.findByRole("link", { name: "Профиль" });
    expect(link.getAttribute("href")).toBe("/app/profile");
  });

  it("falls back to the email initial when name is empty", async () => {
    render(
      <RouterProvider
        router={testRouter(
          <AppHeader user={{ ...user, name: "", email: "ivan@example.com" }} />,
        )}
      />,
    );
    expect(await screen.findByText("I")).toBeTruthy();
  });

  it("falls back to ? when both name and email are empty", async () => {
    render(
      <RouterProvider
        router={testRouter(
          <AppHeader user={{ ...user, name: "", email: null }} />,
        )}
      />,
    );
    expect(await screen.findByText("?")).toBeTruthy();
  });
});

describe("AccountSummary", () => {
  it("shows the avatar initial, name and the month of joining", () => {
    render(
      <AccountSummary
        user={user}
        memberSince="2026-10-15T12:00:00.000Z"
        onChanged={noop}
      />,
    );
    expect(screen.getByText("Gamer")).toBeTruthy();
    expect(screen.getByText("G")).toBeTruthy();
    expect(screen.getByText("с нами с октября 2026")).toBeTruthy();
  });

  it("falls back to the email local part, then to ?", () => {
    const { rerender } = render(
      <AccountSummary
        user={{ ...user, name: "", email: "ivan@example.com" }}
        onChanged={noop}
      />,
    );
    expect(screen.getByText("ivan")).toBeTruthy();
    rerender(
      <AccountSummary
        user={{ ...user, name: "", email: null }}
        onChanged={noop}
      />,
    );
    expect(screen.getAllByText("?")).toHaveLength(2);
  });

  it("renames; a refusal keeps the form with the reason", async () => {
    const updateName = spyOn(auth, "updateName")
      .mockResolvedValueOnce({ error: "INVALID_NAME" })
      .mockResolvedValueOnce({ error: null });
    const onChanged = mock(() => {});
    render(<AccountSummary user={user} onChanged={onChanged} />);
    fireEvent.click(button("Изменить имя"));
    fireEvent.change(screen.getByLabelText("Имя"), {
      target: { value: " Новый " },
    });
    fireEvent.click(button("Сохранить"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Имя — от 1 до 40 символов",
    );
    expect(onChanged).not.toHaveBeenCalled();

    fireEvent.click(button("Сохранить"));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(updateName).toHaveBeenLastCalledWith("Новый");
    expect(screen.queryByLabelText("Имя")).toBeNull();
    updateName.mockRestore();
  });
});
