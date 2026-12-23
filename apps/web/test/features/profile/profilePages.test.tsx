// Разделы профиля на настоящих маршрутах `/app/profile/*`; атомы RPC подменены.
// `signOut` — `spyOn`, а не `mock.module`: тот глобален на весь прогон (см. `login.test.tsx`).
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  type CurrentUserShape,
  type DeletionConfirm,
  DeletionBlocked,
  DeletionNotConfirmed,
  defaultStreamSettings,
  type PlayerPlan,
  type ProfileView,
  type StreamSettings,
} from "@cg/rpc";
import { RegistryProvider } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { toast } from "sonner";
import { BrandProvider, WEB_BRANDS } from "../../../src/brands";
import * as auth from "../../../src/features/auth/client";
import { mockRpc } from "../../moduleStubs";

type Failure = { readonly _tag: string };

const user: CurrentUserShape = {
  id: "u1",
  name: "Gamer",
  image: null,
  role: "player",
  steamId: null,
  email: "gamer@example.test",
  emailVerified: true,
};
const tariff = {
  id: "t1",
  name: "Базовый",
  priceRub: null,
  queuePriority: 0,
  monthlyMinutes: 1200,
  rollover: false,
  maxResolution: "1080p",
  maxBitrateMbps: 20,
  maxSessionMinutes: null,
} as const;
const plan: PlayerPlan = {
  tariff,
  remainingMinutes: 744,
  grantEndsAt: null,
  nextRefillAt: "2026-12-31T21:00:00.000Z",
  tariffs: [tariff],
  hourPacks: [],
};
const device = (id: string, current: boolean) => ({
  id,
  userAgent:
    "Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0",
  ipAddress: "203.0.113.10",
  lastSeenAt: "2020-10-21T09:00:00.000Z",
  current,
});

const success = <A,>(value: A) =>
  Atom.make<AsyncResult.AsyncResult<A, Failure>>(AsyncResult.success(value));

const server = {
  me: user,
  devices: [device("d1", true), device("d2", false)],
  requested: Effect.succeed("code") as Effect.Effect<DeletionConfirm, Failure>,
  removed: Effect.void as Effect.Effect<void, Failure>,
  calls: [] as unknown[],
};
const call = (name: string) =>
  Atom.fn((args: { readonly payload: unknown }) =>
    Effect.sync(() => void server.calls.push([name, args.payload])),
  );
const view = <A,>(read: () => A) =>
  Atom.make((): AsyncResult.AsyncResult<A, Failure> =>
    AsyncResult.success(read()),
  );

mockRpc(() => ({
  meAtom: view(() => server.me),
  providersAtom: success({
    google: true,
    yandex: true,
    pocketId: true,
    telegram: true,
  }),
  profileAtom: view((): ProfileView => ({
    memberSince: "2026-10-15T12:00:00.000Z",
    devices: server.devices,
  })),
  accountPlanAtom: success(plan),
  streamSettingsAtom: success<StreamSettings>(defaultStreamSettings),
  saveStreamSettingsAtom: call("save"),
  signOutDeviceAtom: call("signOutDevice"),
  signOutOthersAtom: call("signOutOthers"),
  reportBugAtom: call("reportBug"),
  requestDeletionAtom: Atom.fn((_: unknown) =>
    Effect.suspend(() => server.requested),
  ),
  deleteAccountAtom: Atom.fn((args: { readonly payload: unknown }) =>
    Effect.suspend(() => {
      server.calls.push(["delete", args.payload]);
      return server.removed;
    }),
  ),
}));

const routes = await import("../../../src/routes/app");
const { profileRoute } = await import("../../../src/routes/profile");
const { rootRoute } = await import("../../../src/routes/__root");

const routeTree = rootRoute.addChildren([
  profileRoute,
  routes.appRoute.addChildren([
    routes.appPlansRoute,
    routes.appProfileRoute.addChildren([
      routes.appProfileAccountRoute,
      routes.appProfilePlanRoute,
      routes.appProfileGameRoute,
      routes.appProfileDevicesRoute,
      routes.appProfileDataRoute,
    ]),
  ]),
]);

const open = (path: string, brand: keyof typeof WEB_BRANDS = "gamecrate") => {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <RegistryProvider>
      <BrandProvider brand={WEB_BRANDS[brand]}>
        <RouterProvider router={router} />
      </BrandProvider>
    </RegistryProvider>,
  );
  return router;
};
const button = (name: string) =>
  screen.findByRole<HTMLButtonElement>("button", { name });

// Без подмены раздел «Аккаунт» шлёт настоящий запрос: в CI сервера нет, и тест падает.
let linked: ReturnType<typeof spyOn<typeof auth, "listLinkedAccounts">>;

beforeEach(() => {
  linked = spyOn(auth, "listLinkedAccounts").mockResolvedValue([]);
  server.me = user;
  server.devices = [device("d1", true), device("d2", false)];
  server.requested = Effect.succeed("code");
  server.removed = Effect.void;
  server.calls = [];
});

afterEach(() => linked.mockRestore());

describe("profile layout", () => {
  it("old /profile leads to the account section and keeps the link error", async () => {
    const toastError = spyOn(toast, "error").mockImplementation(
      () => "" as never,
    );
    const router = open("/profile?error=LAST_LOGIN_METHOD");
    const section = await screen.findByRole("link", { name: "Аккаунт" });
    expect(section.getAttribute("aria-current")).toBe("page");
    expect(router.state.location.pathname).toBe("/app/profile");
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Нельзя отвязать последний способ входа",
      ),
    );
    expect(await button("Привязать Google")).toBeTruthy();
    expect(await button("Подключить Steam")).toBeTruthy();
    toastError.mockRestore();
  });

  it("the profile stays active in the rail and tabs inside a section", async () => {
    open("/app/profile/data");
    await screen.findByRole("link", { name: "Мои данные" });
    const links = screen.getAllByRole("link", { name: "Профиль" });
    expect(links.map((link) => link.getAttribute("aria-current"))).toEqual([
      "page",
      "page",
    ]);
  });

  it("on a phone the bug report opens from the profile, not from the tabs", async () => {
    open("/app/profile/devices");
    await screen.findByRole("heading", { name: "Профиль" });
    for (const nav of screen.getAllByRole("navigation", { name: "Разделы" })) {
      const inRail = nav.className.includes("w-[84px]");
      expect(
        within(nav).queryAllByRole("button", { name: "Сообщить о проблеме" }),
      ).toHaveLength(inRail ? 1 : 0);
    }
    const inProfile = screen
      .getAllByRole("button", { name: "Сообщить о проблеме" })
      .filter((button) => button.closest("nav") === null);
    expect(inProfile).toHaveLength(1);
    expect(inProfile[0]!.className).toContain("md:hidden");
    fireEvent.click(inProfile[0]!);
    expect(
      await screen.findByRole("dialog", { name: "Сообщить о проблеме" }),
    ).toBeTruthy();
  });

  const report = async () => {
    const inProfile = (
      await screen.findAllByRole("button", { name: "Сообщить о проблеме" })
    ).find((el) => el.closest("nav") === null)!;
    fireEvent.click(inProfile);
    fireEvent.change(await screen.findByLabelText("Что случилось"), {
      target: { value: "зависло" },
    });
    fireEvent.click(await button("Отправить"));
    await waitFor(() => expect(server.calls).toHaveLength(1));
    return (server.calls[0] as [string, { page: string }])[1].page;
  };

  it("a bug report names the page the player came from, through sections too", async () => {
    const router = open("/app/plans?from=test");
    fireEvent.click(
      (await screen.findAllByRole("link", { name: "Профиль" }))[0]!,
    );
    fireEvent.click(await screen.findByRole("link", { name: "Устройства" }));
    await waitFor(() =>
      expect(router.state.resolvedLocation?.pathname).toBe(
        "/app/profile/devices",
      ),
    );
    expect(await report()).toBe("/app/plans?from=test → /app/profile/devices");
  });

  it("a profile opened directly reports only itself", async () => {
    open("/app/profile");
    expect(await report()).toBe("/app/profile");
  });

  it("only an admin sees the admin link", async () => {
    server.me = { ...user, role: "admin" };
    open("/app/profile/data");
    expect(
      (await screen.findByRole("link", { name: "Админка" })).getAttribute(
        "href",
      ),
    ).toBe("/admin");
  });
});

describe("plan section", () => {
  it("shows the balance and disabled payment stubs", async () => {
    open("/app/profile/plan");
    expect(await screen.findByText("Базовый")).toBeTruthy();
    expect(
      screen.getByText("Осталось 12 ч 24 мин · пополнение 1 января"),
    ).toBeTruthy();
    expect((await button("Привязать карту")).disabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("switch", { name: "Автопродление" })
        .disabled,
    ).toBe(true);
  });

  it("a partner storefront has no card and payments", async () => {
    open("/app/profile/plan", "beeline");
    expect(await screen.findByText("Базовый")).toBeTruthy();
    expect(screen.queryByText("Способ оплаты")).toBeNull();
    expect(screen.queryByText("История платежей")).toBeNull();
  });
});

describe("game section", () => {
  it("saves a switched preference; resolution follows the tariff", async () => {
    open("/app/profile/game");
    fireEvent.click(
      await screen.findByRole("switch", {
        name: "Печатать на своей раскладке",
      }),
    );
    expect(screen.queryByText("Разрешение")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Вручную" }));
    expect(
      screen.getByRole<HTMLButtonElement>("radio", { name: "1440p" }).disabled,
    ).toBe(true);
    await waitFor(() =>
      expect(server.calls).toEqual([
        [
          "save",
          { ...defaultStreamSettings, localLayout: true, quality: "manual" },
        ],
      ]),
    );
  });
});

describe("devices section", () => {
  it("signs out one device and all others, never the current one", async () => {
    open("/app/profile/devices");
    expect(await screen.findByText("сейчас · 203.0.113.10")).toBeTruthy();
    expect(screen.getByText("21 окт 2020 · 203.0.113.10")).toBeTruthy();
    fireEvent.click(await button("Выйти на устройстве Firefox · Linux"));
    await waitFor(() =>
      expect(server.calls).toEqual([["signOutDevice", { id: "d2" }]]),
    );
    const others = await button("Выйти на всех, кроме этого");
    await waitFor(() => expect(others.disabled).toBe(false));
    fireEvent.click(others);
    await waitFor(() =>
      expect(server.calls.at(-1)).toEqual(["signOutOthers", undefined]),
    );
  });

  it("a single device has nothing to sign out", async () => {
    server.devices = [device("d1", true)];
    open("/app/profile/devices");
    await screen.findByText("это устройство");
    expect(
      screen.queryByRole("button", { name: /на всех|на устройстве/ }),
    ).toBeNull();
  });
});

describe("account deletion", () => {
  const remove = "Удалить аккаунт и данные";

  it("a running game blocks it before the dialog", async () => {
    server.requested = Effect.fail(new DeletionBlocked({ reason: "session" }));
    open("/app/profile/data");
    fireEvent.click(await button(remove));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Сначала завершите игру",
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("a wrong code keeps the dialog, the right one deletes and signs out", async () => {
    const signOut = spyOn(auth, "signOut").mockResolvedValue(undefined);
    server.removed = Effect.fail(new DeletionNotConfirmed({ reason: "wrong" }));
    open("/app/profile/data");
    fireEvent.click(await button(remove));
    const input =
      await screen.findByLabelText<HTMLInputElement>("Код из письма");
    expect(
      screen.getByText(/Мы отправили код на gamer@example\.test/),
    ).toBeTruthy();
    const confirm = await button("Удалить навсегда");
    expect(confirm.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "000000" } });
    fireEvent.click(confirm);
    expect((await screen.findByRole("alert")).textContent).toBe("Неверный код");
    expect(input.value).toBe("");
    expect(signOut).not.toHaveBeenCalled();

    server.removed = Effect.void;
    fireEvent.change(input, { target: { value: "123456" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(server.calls).toEqual([
      ["delete", { confirmation: "000000" }],
      ["delete", { confirmation: "123456" }],
    ]);
    signOut.mockRestore();
  });

  it("without an email asks for the word", async () => {
    server.requested = Effect.succeed("word");
    open("/app/profile/data");
    fireEvent.click(await button(remove));
    const input = await screen.findByLabelText("Слово для подтверждения");
    const confirm = await button("Удалить навсегда");
    fireEvent.change(input, { target: { value: "да" } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "Удалить" } });
    expect(confirm.disabled).toBe(false);
  });
});
