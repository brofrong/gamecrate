// Клиент RPC открывает реальный WebSocket, поэтому RPC подменяется через `mockRpc`
// (подмена общая на прогон, см. `moduleStubs.ts`); маршруты импортируются динамически
// после неё — у каждого файла свой граф модулей, и атомы `myGamesPage.test.tsx` и этого
// файла не пересекаются.
//
// `trendingAtom` — писуемый атом: `refresh` (`useAtomRefresh`) не идёт в сеть, а
// восстанавливает значение, с которым атом создан, отбрасывая `initialValues`. Тест
// 30-секундного опроса этим пользуется: «до» — из `initialValues`, «после» — в самом атоме.
// Интервал проверяется через `spyOn(setInterval/clearInterval)`, без фейковых таймеров:
// bun + React 19 + `act()` + `jest.useFakeTimers()` срабатывали на 1 мс раньше срока (баг
// связки, воспроизводится без атомов). Важно лишь, с каким `timeout` вызван `setInterval`
// и что `clearInterval` снимает этот `id` при размонтировании.
import { describe, expect, it, spyOn } from "bun:test";
import type {
  CurrentUserShape,
  LibraryEntry,
  LibraryView,
  SessionView,
  TimeSummary,
  TrendingEntry,
  TrendingView,
} from "@cg/rpc";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Cause, Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryProvider } from "@effect/atom-react";
import {
  currentMonth,
  formatMonth,
  monthShift,
} from "../../../src/shared/lib/formatTime";
import { mockRpc } from "../../moduleStubs";

/** Элемент `initialValues` у `RegistryProvider` — без своего `any` в этом файле. */
type InitialValue =
  NonNullable<
    Parameters<typeof RegistryProvider>[0]["initialValues"]
  > extends Iterable<infer T>
    ? T
    : never;

const trendingEntry = (
  patch: Partial<TrendingEntry> & { appId: number; name: string },
): TrendingEntry => ({
  coverUrl: `https://cdn.cloudflare.steamstatic.com/steam/apps/${patch.appId}/header.jpg`,
  cloud: { _tag: "Missing" },
  inLibrary: true,
  store: null,
  stat: null,
  ...patch,
});

const trendingView = (patch: Partial<TrendingView> = {}): TrendingView => ({
  crate: [],
  topSellers: [],
  mostPlayed: [],
  newReleases: [],
  ...patch,
});

const crateStat = (
  playing: number,
  players: number,
  period: "week" | "month" = "week",
) => ({ _tag: "Crate", playing, players, period }) as const;

const storeInfo = (
  patch: Partial<NonNullable<TrendingEntry["store"]>> = {},
): NonNullable<TrendingEntry["store"]> => ({
  capsuleUrl: null,
  headerUrl: null,
  heroUrl: null,
  shortDescription: "",
  price: {
    _tag: "Paid",
    text: "900 ₽",
    fullText: "1200 ₽",
    discountPercent: 25,
  },
  reviewPercent: null,
  clip: null,
  ...patch,
});

/** Зашитое в `trendingAtom` значение «после перезапроса» — см. комментарий выше. */
const AFTER_REFRESH = trendingView({
  crate: [trendingEntry({ appId: 99, name: "After Refresh Game" })],
});

const meAtom = Atom.make(
  AsyncResult.initial<CurrentUserShape, { readonly _tag: string }>(),
);
const libraryAtom = Atom.make(AsyncResult.initial());
const recentAtom = Atom.make(AsyncResult.initial());
const activeSessionAtom = Atom.make(
  AsyncResult.initial<SessionView | null, { readonly _tag: string }>(),
);
const providersAtom = Atom.make(AsyncResult.initial());
const trendingAtom = Atom.make(
  AsyncResult.success<TrendingView, { readonly _tag: string }>(AFTER_REFRESH),
);
const adminPingAtom = Atom.make(AsyncResult.initial());
const sessionSettingsAtom = Atom.make(AsyncResult.initial());
// `keepAlive`: без подписчика (пока пользователь не переключил месяц) узел
// семейного атома иначе снимается сразу после монтажа (без подписки на него),
// и `initialValues`, которым тест заранее засевает соседний месяц, пропадает
// до того, как `TimePage` до него доберётся.
const timeSummaryAtom = Atom.family((_month: string) =>
  Atom.keepAlive(
    Atom.make(AsyncResult.initial<TimeSummary, { readonly _tag: string }>()),
  ),
);
const sessionWatchAtom = Atom.family((_sessionId: string) =>
  Atom.make(AsyncResult.initial()),
);
const startSessionAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed({ id: "stub-session" }),
);
const refreshLibraryAtom = Atom.fn(() => Effect.succeed(undefined));
const heartbeatAtom = Atom.fn((_arg: unknown) => Effect.succeed(undefined));
const stopSessionAtom = Atom.fn((_arg: unknown) => Effect.succeed(undefined));
const updateSessionSettingsAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed(undefined),
);

mockRpc(() => ({
  meAtom,
  providersAtom,
  libraryAtom,
  refreshLibraryAtom,
  refreshLibraryArgs: { payload: undefined, reactivityKeys: ["library"] },
  recentAtom,
  trendingAtom,
  timeSummaryAtom,
  adminPingAtom,
  activeSessionAtom,
  startSessionAtom,
  startSessionArgs: (appId: number) => ({
    payload: { appId },
    reactivityKeys: ["session"],
  }),
  sessionWatchAtom,
  heartbeatAtom,
  stopSessionAtom,
  sessionSettingsAtom,
  updateSessionSettingsAtom,
  updateSessionSettingsArgs: (payload: unknown) => ({
    payload,
    reactivityKeys: ["settings"],
  }),
}));

const {
  appRoute,
  appIndexRoute,
  appTrendingRoute,
  appCrateRoute,
  appTimeRoute,
} = await import("../../../src/routes/app");
const { rootRoute } = await import("../../../src/routes/__root");

const user: CurrentUserShape = {
  id: "u1",
  name: "Gamer",
  image: null,
  role: "player",
  steamId: "7656",
  email: null,
  emailVerified: false,
};

const timeSummary = (
  patch: Partial<TimeSummary> & { month: string },
): TimeSummary => ({
  totalMinutes: 0,
  sessionCount: 0,
  byGame: [],
  sessions: [],
  ...patch,
});

function sessionsForMonth(
  month: string,
  count: number,
): TimeSummary["sessions"] {
  const [year, mon] = month.split("-");
  return Array.from({ length: count }, (_, i) => ({
    sessionId: `s${i}`,
    appId: 1,
    name: "Hades",
    startedAt: new Date(
      Number(year),
      Number(mon) - 1,
      1 + (i % 28),
      20,
      0,
    ).toISOString(),
    minutes: 30,
  }));
}

const routeTree = rootRoute.addChildren([
  appRoute.addChildren([
    appIndexRoute,
    appTrendingRoute,
    appCrateRoute,
    appTimeRoute,
  ]),
]);

function renderApp(
  path: string,
  values: {
    me?: CurrentUserShape;
    active?: SessionView | null;
    trending?: TrendingView;
    library?: AsyncResult.AsyncResult<LibraryView, { readonly _tag: string }>;
    time?: ReadonlyArray<readonly [string, TimeSummary]>;
  } = {},
) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const initialValues: Array<InitialValue> = [
    [meAtom, AsyncResult.success(values.me ?? user)],
    [activeSessionAtom, AsyncResult.success(values.active ?? null)],
  ];
  if (values.library !== undefined) {
    initialValues.push([libraryAtom, values.library]);
  }
  if (values.trending !== undefined) {
    initialValues.push([trendingAtom, AsyncResult.success(values.trending)]);
  }
  for (const [month, summary] of values.time ?? []) {
    initialValues.push([timeSummaryAtom(month), AsyncResult.success(summary)]);
  }
  return render(
    <RegistryProvider initialValues={initialValues}>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
}

describe("TrendingPage", () => {
  const cards = (shelf: string) =>
    within(screen.getByRole("region", { name: shelf })).getAllByRole(
      "listitem",
    );

  it("топ GameCrate: места по порядку, живые игроки, движение", async () => {
    renderApp("/app/trending", {
      trending: trendingView({
        crate: [
          trendingEntry({
            appId: 1,
            name: "X Game",
            stat: crateStat(2, 5),
            movement: 2,
          }),
          trendingEntry({
            appId: 2,
            name: "Y Game",
            stat: crateStat(0, 1),
            movement: null,
          }),
          trendingEntry({
            appId: 3,
            name: "Z Game",
            stat: crateStat(0, 3, "month"),
          }),
        ],
      }),
    });

    expect(
      await screen.findByRole("heading", { name: "В тренде" }),
    ).toBeTruthy();
    const [x, y, z] = cards("Топ-10 GameCrate").map((card) => within(card));
    expect(x?.getByText("1")).toBeTruthy();
    expect(x?.getByText("2 играют сейчас")).toBeTruthy();
    expect(
      x?.getByRole("img", { name: "Выше на 2 места за неделю" }),
    ).toBeTruthy();
    expect(y?.getByText("1 игрок за неделю")).toBeTruthy();
    expect(y?.getByText("Новое в топе")).toBeTruthy();
    expect(z?.getByText("3 игрока за месяц")).toBeTruthy();
    // Списки Steam пусты — лент нет.
    expect(
      screen.queryByRole("region", { name: "Лидеры продаж Steam" }),
    ).toBeNull();
  });

  it("цена ведёт в Steam, только если игры нет и она должна заработать", async () => {
    renderApp("/app/trending", {
      trending: trendingView({
        topSellers: [
          trendingEntry({
            appId: 10,
            name: "Paid",
            inLibrary: false,
            store: storeInfo(),
          }),
          trendingEntry({
            appId: 11,
            name: "Free",
            inLibrary: false,
            store: storeInfo({ price: { _tag: "Free" } }),
          }),
          trendingEntry({ appId: 12, name: "Owned", store: storeInfo() }),
          trendingEntry({
            appId: 13,
            name: "Blocked",
            inLibrary: false,
            store: storeInfo(),
            risk: { _tag: "AntiCheat", names: ["BattlEye"] },
          }),
        ],
      }),
    });
    await screen.findByRole("heading", { name: "В тренде" });
    const [paid, free, owned, blocked] = cards("Лидеры продаж Steam").map(
      (card) => within(card),
    );
    const buy = paid?.getByRole("link", {
      name: "Купить в Steam за 900 ₽: Paid",
    });
    expect(buy?.getAttribute("href")).toBe(
      "https://store.steampowered.com/app/10",
    );
    expect(paid?.getByText("−25%")).toBeTruthy();
    expect(
      paid?.getByRole("link", { name: "Игра: Paid" }).getAttribute("href"),
    ).toBe("/app/game/10");
    expect(
      free?.getByRole("link", { name: "Забрать бесплатно в Steam: Free" }),
    ).toBeTruthy();
    expect(owned?.queryByRole("link", { name: /Steam/ })).toBeNull();
    expect(owned?.getByText("есть у тебя")).toBeTruthy();
    expect(blocked?.queryByRole("link", { name: /Steam/ })).toBeNull();
    expect(blocked?.getByText("вряд ли заработает")).toBeTruthy();
  });

  it("витрина листается сама по концу полоски и по клику", async () => {
    renderApp("/app/trending", {
      trending: trendingView({
        crate: [trendingEntry({ appId: 1, name: "First" })],
        newReleases: [
          trendingEntry({
            appId: 2,
            name: "Second",
            inLibrary: false,
            store: storeInfo(),
          }),
        ],
      }),
    });
    const spot = within(
      await screen.findByRole("region", { name: "Главное в тренде" }),
    );
    expect(spot.getByRole("heading").textContent).toBe("First");
    expect(spot.getByRole("link", { name: "Перейти к игре" })).toBeTruthy();

    fireEvent.animationEnd(spot.getByTestId("spotlight-progress"));
    expect(spot.getByRole("heading").textContent).toBe("Second");
    expect(
      spot
        .getByRole("link", { name: "Купить в Steam за 900 ₽" })
        .getAttribute("href"),
    ).toBe("https://store.steampowered.com/app/2");

    fireEvent.animationEnd(spot.getByTestId("spotlight-progress"));
    expect(spot.getByRole("heading").textContent).toBe("First");
    fireEvent.click(
      spot.getByRole("button", { name: "Популярная новинка: Second" }),
    );
    expect(spot.getByRole("heading").textContent).toBe("Second");
  });

  it("shows the empty state when all lists are empty", async () => {
    renderApp("/app/trending", { trending: trendingView() });
    expect(
      await screen.findByText("Пока тихо. Запусти что-нибудь первым"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Главное в тренде" }),
    ).toBeNull();
  });

  it("sets up a 30s setInterval for the refresh and clears it on unmount", async () => {
    const before = trendingView({
      crate: [trendingEntry({ appId: 1, name: "Before Game" })],
    });
    // Имя есть и в витрине, и в ленте — ищем карточку ленты.
    const card = (name: string) => ({ name: `Игра: ${name}` });

    // `findByText`/`waitFor` сами опрашивают DOM через `setInterval(…, 50)` — их мок
    // пропускает, иначе сломал бы собственные `findByText`. Перехватывается только
    // `timeout === 30_000` (`TRENDING_REFRESH_MS` в `src/features/library/TrendingPage.tsx`).
    // Узкий интерфейс — у настоящих таймеров смешаны перегрузки DOM, Node и Bun.
    interface IntervalGlobals {
      setInterval(handler: () => void, timeout?: number): number;
      clearInterval(id?: number): void;
    }
    const globals = globalThis as unknown as IntervalGlobals;
    const realSetInterval = globals.setInterval.bind(globals);
    const realClearInterval = globals.clearInterval.bind(globals);
    let tick: (() => void) | undefined;
    const trendingIntervalId = 999_999;

    const setIntervalSpy = spyOn(globals, "setInterval").mockImplementation(
      (handler, timeout) => {
        if (timeout === 30_000) {
          tick = handler;
          return trendingIntervalId;
        }
        return realSetInterval(handler, timeout);
      },
    );
    const clearIntervalSpy = spyOn(globals, "clearInterval").mockImplementation(
      (id) => {
        if (id !== trendingIntervalId) realClearInterval(id);
      },
    );

    try {
      const { unmount } = renderApp("/app/trending", { trending: before });
      expect(await screen.findByRole("link", card("Before Game"))).toBeTruthy();
      expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 30_000);
      expect(tick).toBeInstanceOf(Function);

      // Срабатывание интервала — руками, внутри `act`, без фейковых таймеров
      // (см. комментарий в начале файла про баг связки bun + React 19).
      act(() => {
        tick?.();
      });
      expect(
        await screen.findByRole("link", card("After Refresh Game")),
      ).toBeTruthy();
      expect(screen.queryByRole("link", card("Before Game"))).toBeNull();

      unmount();
      expect(clearIntervalSpy).toHaveBeenCalledWith(trendingIntervalId);
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
    }
  });
});

describe("CratePage", () => {
  const own = (appId: number, name: string): LibraryEntry => ({
    appId,
    name,
    playtimeMinutes: 0,
    protonTier: "pending",
    coverUrl: `/own-games/${appId}/cover.jpg`,
    cloud: { _tag: "Ready" },
    lastPlayedAt: null,
  });
  const portal: LibraryEntry = {
    ...own(620, "Portal 2"),
    coverUrl:
      "https://cdn.cloudflare.steamstatic.com/steam/apps/620/header.jpg",
  };
  const library = (entries: LibraryEntry[]) =>
    AsyncResult.success<LibraryView, { readonly _tag: string }>({
      _tag: "Ready",
      entries,
      syncedAt: null,
      steamProfile: false,
    });

  it("показывает свои игры плитками, без игр Steam и заглушек", async () => {
    renderApp("/app/crate", {
      library: library([portal, own(1900000001, "Ocarina of Time")]),
    });
    expect(
      await screen.findByRole("heading", { name: "Из ящика" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Игры, в которые можно играть без Steam"),
    ).toBeTruthy();
    const tile = screen.getByRole("link", { name: "Игра: Ocarina of Time" });
    expect(tile.getAttribute("href")).toBe("/app/game/1900000001");
    expect(screen.getByText("бесплатно")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Игра: Portal 2" })).toBeNull();
    expect(screen.queryByText("GC")).toBeNull();
  });

  it("сортирует игры по названию", async () => {
    renderApp("/app/crate", {
      library: library([
        own(1900000002, "Star Fox 64"),
        own(1900000001, "Majora's Mask"),
      ]),
    });
    const tiles = await screen.findAllByRole("link", { name: /^Игра: / });
    expect(tiles.map((t) => t.getAttribute("aria-label"))).toEqual([
      "Игра: Majora's Mask",
      "Игра: Star Fox 64",
    ]);
  });

  it("скрытую игру (её получает только админ) помечает «Скрыта от игроков»", async () => {
    renderApp("/app/crate", {
      library: library([
        { ...own(1900000002, "Star Fox 64"), hidden: true },
        own(1900000001, "Majora's Mask"),
      ]),
    });
    const hidden = await screen.findByRole("link", {
      name: "Игра: Star Fox 64",
    });
    // Пометка одна и стоит рядом с плиткой скрытой игры, а не открытой.
    const badges = screen.getAllByText("Скрыта от игроков");
    expect(badges).toHaveLength(1);
    const tile = badges[0]?.parentElement;
    expect(tile?.contains(hidden)).toBe(true);
    expect(
      tile?.contains(screen.getByRole("link", { name: "Игра: Majora's Mask" })),
    ).toBe(false);
  });

  it("без открытых игр — «Пока пусто»", async () => {
    renderApp("/app/crate", { library: library([portal]) });
    expect(await screen.findByText("Пока пусто")).toBeTruthy();
  });

  it("пока библиотека грузится — заготовки плиток", async () => {
    renderApp("/app/crate");
    expect(
      await screen.findByRole("heading", { name: "Из ящика" }),
    ).toBeTruthy();
    expect(screen.getAllByTestId("crate-skeleton").length).toBeGreaterThan(0);
  });

  it("сервер не ответил — «Не удалось связаться с сервером»", async () => {
    renderApp("/app/crate", {
      library: AsyncResult.failure(Cause.fail({ _tag: "Boom" })),
    });
    expect(
      await screen.findByText("Не удалось связаться с сервером"),
    ).toBeTruthy();
  });
});

describe("TimePage", () => {
  it("shows the month total, session count, and the per-game shares", async () => {
    const month = currentMonth(new Date());
    const sessions = sessionsForMonth(month, 35);
    const summary = timeSummary({
      month,
      totalMinutes: 35 * 30,
      sessionCount: 35,
      byGame: [{ appId: 1, name: "Hades", minutes: 35 * 30 }],
      sessions,
    });
    renderApp("/app/time", { time: [[month, summary]] });

    expect(await screen.findByRole("heading", { name: "Время" })).toBeTruthy();
    expect(screen.getByText(formatMonth(month))).toBeTruthy();
    expect(screen.getByText("17 ч 30 м")).toBeTruthy();
    expect(screen.getByText(/35 сессий/)).toBeTruthy();
    expect(screen.getAllByTestId("time-session-row")).toHaveLength(30);

    const more = screen.getByRole("button", { name: "показать ещё 5" });
    fireEvent.click(more);
    expect(screen.getAllByTestId("time-session-row")).toHaveLength(35);
    expect(screen.queryByRole("button", { name: /показать ещё/ })).toBeNull();
  });

  it("resets «показать ещё» when navigating to another month (expanded state must not leak)", async () => {
    const month = currentMonth(new Date());
    const prevMonth = monthShift(month, -1);
    const summaryFor = (m: string) =>
      timeSummary({
        month: m,
        totalMinutes: 35 * 30,
        sessionCount: 35,
        byGame: [{ appId: 1, name: "Hades", minutes: 35 * 30 }],
        sessions: sessionsForMonth(m, 35),
      });
    renderApp("/app/time", {
      time: [
        [month, summaryFor(month)],
        [prevMonth, summaryFor(prevMonth)],
      ],
    });

    expect(await screen.findByText(formatMonth(month))).toBeTruthy();
    expect(screen.getAllByTestId("time-session-row")).toHaveLength(30);
    fireEvent.click(screen.getByRole("button", { name: "показать ещё 5" }));
    expect(screen.getAllByTestId("time-session-row")).toHaveLength(35);

    fireEvent.click(screen.getByRole("button", { name: "Предыдущий месяц" }));
    expect(await screen.findByText(formatMonth(prevMonth))).toBeTruthy();
    expect(screen.getAllByTestId("time-session-row")).toHaveLength(30);
    expect(screen.getByRole("button", { name: "показать ещё 5" })).toBeTruthy();
  });

  it("disables the forward arrow on the current month only", async () => {
    const month = currentMonth(new Date());
    renderApp("/app/time", {
      time: [[month, timeSummary({ month })]],
    });
    const forward = await screen.findByRole("button", {
      name: "Следующий месяц",
    });
    expect(forward.hasAttribute("disabled")).toBe(true);
    const back = screen.getByRole("button", { name: "Предыдущий месяц" });
    expect(back.hasAttribute("disabled")).toBe(false);
  });

  it("shows the empty-month notice", async () => {
    const month = currentMonth(new Date());
    const prevMonth = monthShift(month, -1);
    renderApp(`/app/time?month=${prevMonth}`, {
      time: [[prevMonth, timeSummary({ month: prevMonth })]],
    });
    expect(
      await screen.findByText("В этом месяце ты ещё не играл"),
    ).toBeTruthy();
  });
});

describe("works for a user with steamId: null", () => {
  it("renders «В тренде»", async () => {
    renderApp("/app/trending", {
      me: { ...user, steamId: null },
      trending: trendingView(),
    });
    expect(
      await screen.findByRole("heading", { name: "В тренде" }),
    ).toBeTruthy();
  });

  it("renders «Из ящика»", async () => {
    renderApp("/app/crate", { me: { ...user, steamId: null } });
    expect(
      await screen.findByRole("heading", { name: "Из ящика" }),
    ).toBeTruthy();
  });

  it("renders «Время»", async () => {
    const month = currentMonth(new Date());
    renderApp("/app/time", {
      me: { ...user, steamId: null },
      time: [[month, timeSummary({ month })]],
    });
    expect(await screen.findByRole("heading", { name: "Время" })).toBeTruthy();
  });
});
