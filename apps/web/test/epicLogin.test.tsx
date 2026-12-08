// Привязка Epic Games в профиле (Task 13): экран кода с телефона (`EpicLoginPanel`) и
// строка «Epic Games» в `LoginMethods` (показ/скрытие, подключено/требует переподключения).
// Сам опрос `epic.linkStatus` (`EpicLoginDialog`) не тестируется здесь отдельно — он
// просто подключает реальные атомы `@/rpc` к `EpicLoginPanel`, как `SteamQrLogin` к
// `SteamQrLoginView` (см. комментарий в `steamQrLogin.test.tsx`); в `LoginMethods` он
// подменяется DI-пропом `EpicLogin`, как `QrLogin` в `profile.test.tsx`.
import { describe, expect, it, mock } from "bun:test";
import type { AuthProviders, CurrentUserShape, EpicLoginView } from "@cg/rpc";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EpicLoginPanel } from "../src/components/EpicLogin";
import {
  type LinkedAccount,
  LoginMethods,
} from "../src/components/profile/LoginMethods";

const view = (patch: Partial<EpicLoginView> = {}): EpicLoginView => ({
  status: "waiting",
  userCode: "ABCD-EFGH",
  verifyUrl: "https://www.epicgames.com/activate?userCode=ABCD-EFGH",
  expiresAt: null,
  reason: null,
  ...patch,
});

describe("EpicLoginPanel", () => {
  it("waiting shows QR svg, user code and warning", async () => {
    render(
      <EpicLoginPanel view={view()} onRetry={() => {}} onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(document.querySelector("svg")).not.toBeNull();
    });
    expect(screen.getByText("ABCD-EFGH")).toBeTruthy();
    expect(
      screen.getByText(
        "Вход идёт неофициальным путём, как в Heroic и Legendary. Epic может его изменить без предупреждения.",
      ),
    ).toBeTruthy();
  });

  it("expired shows retry", async () => {
    const onRetry = mock(() => {});
    render(
      <EpicLoginPanel
        view={view({ status: "expired", userCode: null, verifyUrl: null })}
        onRetry={onRetry}
        onClose={() => {}}
      />,
    );

    const button = screen.getByRole("button", { name: "Получить новый код" });
    fireEvent.click(button);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("done calls onClose", async () => {
    const onClose = mock(() => {});
    render(
      <EpicLoginPanel
        view={view({ status: "done" })}
        onRetry={() => {}}
        onClose={onClose}
      />,
    );

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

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
  steamId: null,
  email: null,
  emailVerified: false,
};

const accounts: ReadonlyArray<LinkedAccount> = [
  { id: "acc-google", providerId: "google", accountId: "g1" },
];

const noop = () => {};
const noopUnlink = (_a: LinkedAccount) => {};
const NoEpicDialog = () => null;

describe("LoginMethods — Epic Games", () => {
  it("hides Epic when disabled", () => {
    render(
      <LoginMethods
        user={user}
        accounts={accounts}
        providers={providers}
        onLink={noop}
        onUnlink={noopUnlink}
        onSteamDone={noop}
        busy={null}
        epicStatus={{ enabled: false, account: null }}
        EpicLogin={NoEpicDialog}
      />,
    );
    expect(screen.queryByText(/Epic Games/)).toBeNull();
  });

  it("linked shows name, refresh and unlink", () => {
    render(
      <LoginMethods
        user={user}
        accounts={accounts}
        providers={providers}
        onLink={noop}
        onUnlink={noopUnlink}
        onSteamDone={noop}
        busy={null}
        epicStatus={{
          enabled: true,
          account: {
            displayName: "EpicPlayer",
            state: "ok",
            syncedAt: null,
            syncing: false,
          },
        }}
        EpicLogin={NoEpicDialog}
      />,
    );
    expect(screen.getByText(/Epic Games/)).toBeTruthy();
    expect(screen.getByText(/EpicPlayer/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Обновить библиотеку" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Отключить" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Переподключить" }),
    ).toBeNull();
  });

  it("relink shows reconnect", () => {
    render(
      <LoginMethods
        user={user}
        accounts={accounts}
        providers={providers}
        onLink={noop}
        onUnlink={noopUnlink}
        onSteamDone={noop}
        busy={null}
        epicStatus={{
          enabled: true,
          account: {
            displayName: "EpicPlayer",
            state: "relink",
            syncedAt: null,
            syncing: false,
          },
        }}
        EpicLogin={NoEpicDialog}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Переподключить" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Обновить библиотеку" }),
    ).toBeNull();
  });
});
