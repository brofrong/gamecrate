// `EpicLoginScreen` принимает `start`/`status`/`cancel` простыми функциями — тест без сокета.
// `EpicLoginDialog` (подключает настоящие атомы `src/features/account/rpc.ts`) отдельно не
// тестируется: в `LoginMethods` его заменяет DI-проп `EpicLogin`.
import { describe, expect, it, mock } from "bun:test";
import {
  type AuthProviders,
  type CurrentUserShape,
  EPIC_ACCOUNT_URL,
  type EpicLoginView,
  epicCorrectiveActionReason,
} from "@cg/rpc";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  EpicLoginPanel,
  EpicLoginScreen,
  type EpicLoginStatusResult,
} from "../../../src/features/account/EpicLogin";
import {
  type LinkedAccount,
  LoginMethods,
} from "../../../src/features/account/LoginMethods";

const view = (patch: Partial<EpicLoginView> = {}): EpicLoginView => ({
  status: "waiting",
  userCode: "ABCD-EFGH",
  verifyUrl: "https://www.epicgames.com/activate?userCode=ABCD-EFGH",
  expiresAt: null,
  reason: null,
  ...patch,
});

/** Короткий интервал опроса — тест не ждёт настоящую секунду на каждый шаг. */
const POLL_MS = 5;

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

  it("expired shows «Время вышло» even with no reason", () => {
    render(
      <EpicLoginPanel
        view={view({ status: "expired", userCode: null, verifyUrl: null })}
        onRetry={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Время вышло")).toBeTruthy();
  });

  it("cancelled with no reason shows a neutral message, not «Время вышло»", () => {
    render(
      <EpicLoginPanel
        view={view({
          status: "cancelled",
          userCode: null,
          verifyUrl: null,
          reason: null,
        })}
        onRetry={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Вход не завершён")).toBeTruthy();
    expect(screen.queryByText("Время вышло")).toBeNull();
  });

  it("failed with a reason shows the reason, not «Время вышло»", () => {
    render(
      <EpicLoginPanel
        view={view({
          status: "failed",
          userCode: null,
          verifyUrl: null,
          reason: "Сначала отвяжите текущий Epic",
        })}
        onRetry={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Сначала отвяжите текущий Epic")).toBeTruthy();
    expect(screen.queryByText("Время вышло")).toBeNull();
  });

  it("corrective action: says what Epic asks, links to the Epic account, retries", () => {
    const onRetry = mock(() => {});
    render(
      <EpicLoginPanel
        view={view({
          status: "failed",
          userCode: null,
          verifyUrl: null,
          reason: epicCorrectiveActionReason("PRIVACY_POLICY_ACCEPTANCE"),
        })}
        onRetry={onRetry}
        onClose={() => {}}
      />,
    );
    expect(
      screen.getByText("Epic Games просит принять политику конфиденциальности"),
    ).toBeTruthy();
    const link = screen.getByRole("link", { name: /epicgames\.com/ });
    expect(link.getAttribute("href")).toBe(EPIC_ACCOUNT_URL);
    expect(link.getAttribute("target")).toBe("_blank");
    fireEvent.click(screen.getByRole("button", { name: "Подключить снова" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("corrective action without a known name asks to confirm account data", () => {
    render(
      <EpicLoginPanel
        view={view({
          status: "failed",
          userCode: null,
          verifyUrl: null,
          reason: epicCorrectiveActionReason(null),
        })}
        onRetry={() => {}}
        onClose={() => {}}
      />,
    );
    expect(
      screen.getByText("Epic Games просит подтвердить данные аккаунта"),
    ).toBeTruthy();
  });
});

describe("EpicLoginScreen", () => {
  const pendingView = (patch: Partial<EpicLoginView> = {}): EpicLoginView => ({
    status: "pending",
    userCode: null,
    verifyUrl: null,
    expiresAt: null,
    reason: null,
    ...patch,
  });

  it("opening calls start exactly once", async () => {
    const start = mock(async () => pendingView());
    const status = mock(async (): Promise<EpicLoginStatusResult> => ({
      kind: "view",
      view: pendingView(),
    }));
    render(
      <EpicLoginScreen
        onDone={() => {}}
        start={start}
        status={status}
        cancel={() => {}}
        pollMs={POLL_MS}
      />,
    );

    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    // Не зовётся снова сам по себе (не от последующих опросов).
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 5));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("retry (after a terminal status) calls start exactly once more", async () => {
    let n = 0;
    const start = mock(async (): Promise<EpicLoginView> => {
      n += 1;
      return n === 1 ? view({ status: "expired" }) : pendingView();
    });
    const status = mock(async (): Promise<EpicLoginStatusResult> => ({
      kind: "view",
      view: pendingView(),
    }));
    render(
      <EpicLoginScreen
        onDone={() => {}}
        start={start}
        status={status}
        cancel={() => {}}
        pollMs={POLL_MS}
      />,
    );

    await waitFor(() => expect(screen.getByText("Время вышло")).toBeTruthy());
    expect(start).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Получить новый код" }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  });

  it("polling stops on a terminal status", async () => {
    const start = mock(async () => pendingView());
    const status = mock(async (): Promise<EpicLoginStatusResult> => ({
      kind: "view",
      view: view({ status: "done" }),
    }));
    render(
      <EpicLoginScreen
        onDone={() => {}}
        start={start}
        status={status}
        cancel={() => {}}
        pollMs={POLL_MS}
      />,
    );

    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    const callsAtDone = status.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 10));
    expect(status.mock.calls.length).toBe(callsAtDone);
  });

  it("polling stops on unmount", async () => {
    const start = mock(async () => pendingView());
    const status = mock(async (): Promise<EpicLoginStatusResult> => ({
      kind: "view",
      view: pendingView(),
    }));
    const { unmount } = render(
      <EpicLoginScreen
        onDone={() => {}}
        start={start}
        status={status}
        cancel={() => {}}
        pollMs={POLL_MS}
      />,
    );

    await waitFor(() => expect(status.mock.calls.length).toBeGreaterThan(0));
    unmount();
    const callsAtUnmount = status.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 10));
    expect(status.mock.calls.length).toBe(callsAtUnmount);
  });

  it("closing (unmounting) while pending/waiting calls cancel", async () => {
    const start = mock(async () => pendingView());
    const status = mock(async (): Promise<EpicLoginStatusResult> => ({
      kind: "view",
      view: pendingView(),
    }));
    const cancel = mock(() => {});
    const { unmount } = render(
      <EpicLoginScreen
        onDone={() => {}}
        start={start}
        status={status}
        cancel={cancel}
        pollMs={POLL_MS}
      />,
    );

    await waitFor(() => expect(status.mock.calls.length).toBeGreaterThan(0));
    unmount();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("closing (unmounting) after done does not call cancel", async () => {
    const start = mock(async () => pendingView());
    const status = mock(async (): Promise<EpicLoginStatusResult> => ({
      kind: "view",
      view: view({ status: "done" }),
    }));
    const cancel = mock(() => {});
    const { unmount } = render(
      <EpicLoginScreen
        onDone={() => {}}
        start={start}
        status={status}
        cancel={cancel}
        pollMs={POLL_MS}
      />,
    );

    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    unmount();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("done calls onDone exactly once", async () => {
    const start = mock(async () => pendingView());
    const status = mock(async (): Promise<EpicLoginStatusResult> => ({
      kind: "view",
      view: view({ status: "done" }),
    }));
    const onDone = mock(() => {});
    render(
      <EpicLoginScreen
        onDone={onDone}
        start={start}
        status={status}
        cancel={() => {}}
        pollMs={POLL_MS}
      />,
    );

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 10));
    expect(onDone).toHaveBeenCalledTimes(1);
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
    expect(screen.queryByRole("button", { name: "Переподключить" })).toBeNull();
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
    expect(screen.getByRole("button", { name: "Переподключить" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Обновить библиотеку" }),
    ).toBeNull();
  });
});
