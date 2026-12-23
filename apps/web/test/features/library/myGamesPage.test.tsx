// Клиент RPC открывает реальный WebSocket, поэтому RPC подменяется через `mockRpc`:
// подмена глобальна на весь прогон `bun test`, все имена даёт `rpcStubs`
// (`moduleStubs.ts`), поверх — атомы этого файла. Значения атомов на каждый тест
// задаёт `RegistryProvider` через `initialValues` — так тесты не делят состояние,
// хотя атомы создаются один раз на файл.
import { describe, expect, it, jest, spyOn } from "bun:test";
import type {
  CurrentUserShape,
  EpicStatus,
  LibraryEntry,
  LibraryView,
  RecentEntry,
  SessionView,
} from "@cg/rpc";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import { mockRpc } from "../../moduleStubs";

const meAtom = Atom.make(
  AsyncResult.initial<CurrentUserShape, { readonly _tag: string }>(),
);
// `libraryAtom` — вычисляемый атом, а не атом-значение: у атома-значения `refresh()` —
// no-op, и тест опроса (`epic.syncing`) не увидел бы перезапроса. `refresh()` отдаёт
// текущее `currentLibrary`, `libraryFetchCount` считает перезапросы. Ловушка: `AtomRegistry`
// вызывает функцию один раз при первом чтении даже при `initialValues` (результат
// отбрасывается), поэтому после монтирования счётчик уже 1, а не 0.
let currentLibrary: AsyncResult.AsyncResult<
  LibraryView,
  { readonly _tag: string }
> = AsyncResult.initial();
let libraryFetchCount = 0;
const libraryAtom = Atom.make(() => {
  libraryFetchCount += 1;
  return currentLibrary;
});
const recentAtom = Atom.make(
  AsyncResult.initial<ReadonlyArray<RecentEntry>, { readonly _tag: string }>(),
);
type Active = AsyncResult.AsyncResult<
  SessionView | null,
  { readonly _tag: string }
>;
// Явный аргумент типа — иначе `Atom.make` вывел бы по значению только
// `Initial<...>`, и `useAtomSet` в тесте «карточка появляется по потоку» не смог бы
// записать туда `AsyncResult.success` (см. тот же приём в `queueWatcher.test.tsx`).
const activeSessionAtom = Atom.make<Active>(AsyncResult.initial());
const providersAtom = Atom.make(AsyncResult.initial());
// `epicStatusAtom` — тоже читаемый атом, по той же причине, что `libraryAtom`:
// тест «после синхронизации перечитывает статус» проверяет, что `refresh()` реально
// пересчитывает его (`epicStatusFetchCount`) и отдаёт `currentEpicStatus`.
let currentEpicStatus: AsyncResult.AsyncResult<
  EpicStatus,
  { readonly _tag: string }
> = AsyncResult.initial();
let epicStatusFetchCount = 0;
const epicStatusAtom = Atom.make(() => {
  epicStatusFetchCount += 1;
  return currentEpicStatus;
});
const trendingAtom = Atom.make(AsyncResult.initial());
const adminPingAtom = Atom.make(AsyncResult.initial());
const sessionSettingsAtom = Atom.make(AsyncResult.initial());
const timeSummaryAtom = Atom.family((_month: string) =>
  Atom.make(AsyncResult.success({ totalMinutes: 0, byGame: [], sessions: [] })),
);
const sessionWatchAtom = Atom.family((_sessionId: string) =>
  Atom.make(AsyncResult.initial()),
);
const startSessionAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed({ id: "stub-session" }),
);
const refreshLibraryAtom = Atom.fn(() =>
  Effect.succeed({
    _tag: "Ready",
    entries: [],
    syncedAt: null,
    steamProfile: true,
  } as LibraryView),
);
// `epic.refresh` с панели Epic: считаем вызовы, ответ не важен — атомы обновляют
// `reactivityKeys`.
let refreshEpicCalls = 0;
const refreshEpicAtom = Atom.fn((_arg: unknown) => {
  refreshEpicCalls += 1;
  return Effect.succeed({ enabled: true, account: null } as EpicStatus);
});
const heartbeatAtom = Atom.fn((_arg: unknown) => Effect.succeed(undefined));
const stopSessionAtom = Atom.fn((_arg: unknown) => Effect.succeed(undefined));
const startSteamLoginAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed({ attemptId: "attempt-1" }),
);
const steamLoginStatusAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed({
    attemptId: "attempt-1",
    status: "waiting" as const,
    qrUrl: "https://s.team/q/1/abc",
    reason: null,
  }),
);
const updateSessionSettingsAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed(undefined),
);

mockRpc(() => ({
  meAtom,
  providersAtom,
  epicStatusAtom,
  libraryAtom,
  refreshLibraryAtom,
  refreshLibraryArgs: { payload: undefined, reactivityKeys: ["library"] },
  refreshEpicAtom,
  refreshEpicArgs: { payload: undefined, reactivityKeys: ["epic", "library"] },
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
  startSteamLoginAtom,
  steamLoginStatusAtom,
  sessionSettingsAtom,
  updateSessionSettingsAtom,
  updateSessionSettingsArgs: (payload: unknown) => ({
    payload,
    reactivityKeys: ["settings"],
  }),
}));

// `appIndexRoute.component` (`src/routes/app.tsx`) уже указывает на `MyGamesPage` — роутер
// рендерит её сам, импортировать компонент напрямую не нужно.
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

const entry = (
  patch: Partial<LibraryEntry> & { appId: number; name: string },
): LibraryEntry => ({
  playtimeMinutes: 0,
  protonTier: "pending",
  coverUrl: `https://cdn.cloudflare.steamstatic.com/steam/apps/${patch.appId}/library_600x900_2x.jpg`,
  cloud: { _tag: "Missing" },
  lastPlayedAt: null,
  ...patch,
});

const ready = (
  entries: ReadonlyArray<LibraryEntry>,
  patch: Partial<Extract<LibraryView, { _tag: "Ready" }>> = {},
): LibraryView => ({
  _tag: "Ready",
  entries,
  syncedAt: "2026-10-23T10:00:00.000Z",
  steamProfile: true,
  ...patch,
});

const routeTree = rootRoute.addChildren([
  appRoute.addChildren([
    appIndexRoute,
    appTrendingRoute,
    appCrateRoute,
    appTimeRoute,
  ]),
]);

function renderMyGames(
  path: string,
  values: {
    me?: CurrentUserShape;
    library?: LibraryView;
    recent?: ReadonlyArray<RecentEntry>;
    active?: SessionView | null;
    epicStatus?: EpicStatus;
  } = {},
) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  // `currentLibrary`/`libraryFetchCount` — общий на файл мутабельный стейт за
  // `libraryAtom` (см. его определение выше); каждый рендер начинает с чистого счёта.
  currentLibrary = AsyncResult.success(values.library ?? ready([]));
  libraryFetchCount = 0;
  currentEpicStatus = AsyncResult.success(
    values.epicStatus ?? { enabled: false, account: null },
  );
  epicStatusFetchCount = 0;
  return render(
    <RegistryProvider
      initialValues={[
        [meAtom, AsyncResult.success(values.me ?? user)],
        [libraryAtom, AsyncResult.success(values.library ?? ready([]))],
        [recentAtom, AsyncResult.success(values.recent ?? [])],
        [activeSessionAtom, AsyncResult.success(values.active ?? null)],
        [
          epicStatusAtom,
          AsyncResult.success(
            values.epicStatus ?? { enabled: false, account: null },
          ),
        ],
      ]}
    >
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
}

describe("MyGamesPage", () => {
  it("splits a ready library into «готовы к запуску» and «нужна установка»", async () => {
    const entries = [
      entry({ appId: 1, name: "Balatro", cloud: { _tag: "Ready" } }),
      entry({ appId: 2, name: "Hades", cloud: { _tag: "Ready" } }),
      entry({ appId: 3, name: "Elden Ring", cloud: { _tag: "Missing" } }),
      entry({
        appId: 4,
        name: "Baldur's Gate 3",
        cloud: { _tag: "Installing", percent: 40 },
      }),
    ];
    renderMyGames("/app", { library: ready(entries) });

    expect(
      await screen.findByRole("heading", { name: /^Готовы к запуску/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: /^Нужна установка/ }),
    ).toBeTruthy();
    expect(screen.getAllByText("(2)")).toHaveLength(2);
    expect(
      screen.queryByRole("heading", { name: /Нужен вход в Steam/ }),
    ).toBeNull();
  });

  it("shows one «нужен вход в Steam» section without a cloud profile", async () => {
    const entries = [
      entry({ appId: 1, name: "Balatro", cloud: { _tag: "Ready" } }),
      entry({ appId: 2, name: "Hades", cloud: { _tag: "Ready" } }),
      entry({ appId: 3, name: "Elden Ring", cloud: { _tag: "Missing" } }),
      entry({
        appId: 4,
        name: "Baldur's Gate 3",
        cloud: { _tag: "Installing", percent: 40 },
      }),
    ];
    renderMyGames("/app", {
      library: ready(entries, { steamProfile: false }),
    });

    expect(
      await screen.findByRole("heading", { name: /^Нужен вход в Steam/ }),
    ).toBeTruthy();
    expect(screen.getByText("(4)")).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: /^Готовы к запуску/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: /^Нужна установка/ }),
    ).toBeNull();
  });

  it("hides «Запускал недавно» and filters sections when q is set", async () => {
    const entries = [
      entry({ appId: 1, name: "Hades", cloud: { _tag: "Ready" } }),
      entry({ appId: 2, name: "Elden Ring", cloud: { _tag: "Missing" } }),
    ];
    const recent: ReadonlyArray<RecentEntry> = [
      {
        appId: 1,
        name: "Hades",
        coverUrl: entries[0]!.coverUrl,
        cloud: { _tag: "Ready" },
        lastPlayedAt: "2026-10-22T10:00:00.000Z",
        lastDurationMinutes: 30,
      },
    ];
    renderMyGames("/app?q=hades", { library: ready(entries), recent });

    expect(
      await screen.findByRole("heading", { name: /^Готовы к запуску/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Запускал недавно")).toBeNull();
    expect(screen.getByRole("link", { name: "Игра: Hades" })).toBeTruthy();
    expect(screen.queryByText("Elden Ring")).toBeNull();
  });

  describe("коллекции Steam", () => {
    const hades = entry({ appId: 1, name: "Hades", cloud: { _tag: "Ready" } });
    const library = ready(
      [
        hades,
        entry({ appId: 2, name: "Outlast", cloud: { _tag: "Ready" } }),
        entry({ appId: 3, name: "Alien", cloud: { _tag: "Missing" } }),
      ],
      { collections: [{ id: "uc-1", name: "Хорроры", appIds: [2, 3] }] },
    );
    const recent: ReadonlyArray<RecentEntry> = [
      {
        appId: 1,
        name: "Hades",
        coverUrl: hades.coverUrl,
        cloud: { _tag: "Ready" },
        lastPlayedAt: "2026-10-22T10:00:00.000Z",
        lastDurationMinutes: 30,
      },
    ];
    const shown = () =>
      screen
        .getAllByRole("link", { name: /^Игра: / })
        .map((link) => link.getAttribute("aria-label"));

    it("выбранная коллекция — только её игры, без «Запускал недавно»", async () => {
      renderMyGames("/app?collection=uc-1", { library, recent });
      expect(
        await screen.findByRole("heading", { name: /^Готовы к запуску/ }),
      ).toBeTruthy();
      expect(shown()).toEqual(["Игра: Outlast", "Игра: Alien"]);
      expect(screen.queryByText("Запускал недавно")).toBeNull();
    });

    it("ссылка на удалённую коллекцию открывает все игры", async () => {
      renderMyGames("/app?collection=uc-gone", { library });
      await screen.findByRole("heading", { name: /^Готовы к запуску/ });
      expect(shown()).toHaveLength(3);
      expect(screen.getByRole("button", { name: "Фильтры" })).toBeTruthy();
    });

    it("ничего не подошло — подпись и возврат ко всем играм", async () => {
      renderMyGames("/app?collection=uc-1&q=hades", { library });
      fireEvent.click(
        await screen.findByRole("button", { name: "Показать все игры" }),
      );
      await screen.findByRole("heading", { name: /^Готовы к запуску/ });
      expect(shown()).toHaveLength(3);
    });
  });

  it("renders «Запускал недавно» as regular tiles with date · duration caption", async () => {
    const entries = [
      entry({ appId: 620, name: "Portal 2", cloud: { _tag: "Ready" } }),
    ];
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const recent: ReadonlyArray<RecentEntry> = [
      {
        appId: 620,
        name: "Portal 2",
        coverUrl: entries[0]!.coverUrl,
        cloud: { _tag: "Ready" },
        lastPlayedAt: yesterday,
        lastDurationMinutes: 80,
      },
    ];
    renderMyGames("/app", { library: ready(entries), recent });

    expect(await screen.findByText("Запускал недавно")).toBeTruthy();
    expect(screen.getByText("вчера · 1 ч 20 м")).toBeTruthy();
    expect(
      screen.getAllByRole("link", { name: "Игра: Portal 2" }),
    ).toHaveLength(2);
    expect(screen.getByRole("link", { name: "все сессии →" })).toBeTruthy();
  });

  it("caps a section at 24 tiles and leaves a sentinel for the rest", async () => {
    // Другие файлы набора подменяют IntersectionObserver «всегда виден» (глобально
    // на прогон) — здесь маячок не должен срабатывать, иначе секция догрузит всё.
    window.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as never;
    const entries = Array.from({ length: 30 }, (_, i) =>
      entry({ appId: 1000 + i, name: `Game ${i}` }),
    );
    renderMyGames("/app", { library: ready(entries) });

    expect(
      await screen.findAllByRole("link", { name: /^Игра: / }),
    ).toHaveLength(24);
    expect(screen.getByRole("status").textContent).toBe("ещё 6");
    expect(screen.queryByRole("button", { name: /Показать ещё/ })).toBeNull();
  });

  it("shows the private-profile notice for a private Steam library", async () => {
    renderMyGames("/app", { library: { _tag: "Private", entries: [] } });
    expect(
      await screen.findByText("Откройте „Сведения об играх“"),
    ).toBeTruthy();
  });

  it("shows ConnectSteam when the user has no steamId", async () => {
    renderMyGames("/app", { me: { ...user, steamId: null } });
    expect(await screen.findByText("Подключите Steam")).toBeTruthy();
  });

  const soh = entry({
    appId: 1900000001,
    name: "Ocarina of Time",
    coverUrl: "/own-games/1900000001/cover.jpg",
    cloud: { _tag: "Ready" },
  });

  const sohRecent: RecentEntry = {
    appId: 1900000001,
    name: "Ocarina of Time",
    coverUrl: "/own-games/1900000001/cover.jpg",
    cloud: { _tag: "Ready" },
    lastPlayedAt: "2026-11-04T10:00:00.000Z",
    lastDurationMinutes: 30,
  };

  it("своих игр нет в сетке, поиске и счётчике — они в «Из ящика»", async () => {
    renderMyGames("/app", {
      library: ready([
        entry({ appId: 620, name: "Portal 2", cloud: { _tag: "Ready" } }),
        soh,
      ]),
    });
    expect(
      await screen.findByRole("link", { name: "Игра: Portal 2" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: "Игра: Ocarina of Time" }),
    ).toBeNull();
    expect(screen.getByText("1 игра, 1 готова")).toBeTruthy();
    expect(screen.getByPlaceholderText("Найти среди 1 игр")).toBeTruthy();
  });

  it("своя игра остаётся в «Запускал недавно»", async () => {
    renderMyGames("/app", {
      library: ready([soh]),
      recent: [sohRecent],
    });
    expect(
      await screen.findByRole("heading", { name: /^Запускал недавно/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Игра: Ocarina of Time" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: /^Готовы к запуску/ }),
    ).toBeNull();
  });

  it("без Steam: «Подключите Steam», без ссылок на скрытый раздел «Из ящика»", async () => {
    renderMyGames("/app", {
      me: { ...user, steamId: null },
      library: ready([soh], { syncedAt: null, steamProfile: false }),
    });
    expect(await screen.findByText("Подключите Steam")).toBeTruthy();
    expect(document.querySelector('a[href="/app/crate"]')).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Игра: Ocarina of Time" }),
    ).toBeNull();
  });

  it("при закрытом профиле своей игры в сетке нет", async () => {
    renderMyGames("/app", { library: { _tag: "Private", entries: [soh] } });
    expect(
      await screen.findByText("Откройте „Сведения об играх“"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: "Игра: Ocarina of Time" }),
    ).toBeNull();
  });

  it("без Steam, но с Epic: EGS-игры видны в сетке", async () => {
    const egsEntry = entry({
      appId: 1800000005,
      name: "Alan Wake 2",
      cloud: { _tag: "Ready" },
      coverUrl: "",
    });
    renderMyGames("/app", {
      me: { ...user, steamId: null },
      library: ready([egsEntry], { syncedAt: null, steamProfile: false }),
    });
    expect(await screen.findByText("Подключите Steam")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Игра: Alan Wake 2" }),
    ).toBeTruthy();
  });

  it("/app?store=epic — в сетке только игры EGS, переключатель магазина виден", async () => {
    const portal = entry({
      appId: 620,
      name: "Portal 2",
      cloud: { _tag: "Ready" },
    });
    const hades = entry({
      appId: 1800000007,
      name: "Hades",
      cloud: { _tag: "Ready" },
      coverUrl: "",
    });
    renderMyGames("/app?store=epic", { library: ready([portal, hades]) });
    expect(
      await screen.findByRole("link", { name: "Игра: Hades" }),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Игра: Portal 2" })).toBeNull();
    expect(screen.getByRole("group", { name: "Магазин" })).toBeTruthy();
  });

  it("закрытый Steam-профиль, но с Epic: EGS-игры видны в сетке", async () => {
    const egsEntry = entry({
      appId: 1800000006,
      name: "Control",
      cloud: { _tag: "Ready" },
      coverUrl: "",
    });
    renderMyGames("/app", {
      library: { _tag: "Private", entries: [egsEntry] },
    });
    expect(
      await screen.findByText("Откройте „Сведения об играх“"),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Игра: Control" })).toBeTruthy();
  });

  it("старый адрес /app?status=free открывает «Из ящика»", async () => {
    renderMyGames("/app?status=free", { library: ready([soh]) });
    expect(
      await screen.findByRole("heading", { name: "Из ящика" }),
    ).toBeTruthy();
  });

  it("одна строка поиска и одна кнопка «Фильтры» на всех экранах, без отдельных иконок в шапке", async () => {
    renderMyGames("/app", { library: ready([entry({ appId: 1, name: "A" })]) });
    const input = await screen.findByLabelText("Найти игру");
    expect(screen.getAllByRole("button", { name: /Фильтры/ })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Поиск" })).toBeNull();
    // Строка поиска прилипает и не прячется на телефоне.
    const dock = screen.getByTestId("filter-dock");
    expect(dock.contains(input)).toBe(true);
    expect(dock.classList.contains("sticky")).toBe(true);
    expect(dock.classList.contains("hidden")).toBe(false);
  });

  it("на узком экране кнопка «Фильтры» открывает шторку", async () => {
    // Узкий экран — подменой `matchMedia` (исходный вернёт `test/setup.ts`).
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes("max-width"),
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList) as typeof window.matchMedia;
    renderMyGames("/app", {
      library: ready([entry({ appId: 1, name: "A" })]),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Фильтры/ }));
    expect(screen.getByRole("dialog", { name: "Фильтры" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Показать 1 игр/ })).toBeTruthy();
  });

  it("shows the header summary line", async () => {
    const entries = Array.from({ length: 148 }, (_, i) =>
      entry({
        appId: 1000 + i,
        name: `Game ${i}`,
        cloud: i < 12 ? { _tag: "Ready" } : { _tag: "Missing" },
      }),
    );
    renderMyGames("/app", { library: ready(entries) });
    expect(await screen.findByText("148 игр, 12 готовы")).toBeTruthy();
  });
});

describe("активная сессия на «Моих играх»", () => {
  const playing: SessionView = {
    id: "c4480d07-6418-4dfa-80fc-bd344bfbc027",
    appId: 1900000001,
    gameName: "Ocarina of Time",
    state: "playing",
    streamReady: true,
    failReason: null,
    idleDeadline: null,
    installPercent: null,
    stage: "visible",
    installStage: null,
    hadInstall: false,
    timing: null,
    playedSeconds: 10,
    previousPlayedAt: null,
    createdAt: "2026-11-05T09:45:15.000Z",
    queue: null,
    limit: null,
    stopRequested: false,
    installExpected: false,
    streamToken: null,
    steamDialog: null,
  };
  const library = ready([
    entry({ appId: 1, name: "Balatro", cloud: { _tag: "Ready" } }),
  ]);

  it("плитка запущенной игры подписана, остальные — нет", async () => {
    renderMyGames("/app", {
      library,
      active: { ...playing, appId: 1, gameName: "Balatro" },
    });
    const tile = await screen.findByRole("link", { name: "Игра: Balatro" });
    expect(within(tile).getByText("Запущена")).toBeTruthy();
    expect(screen.getAllByText("Запущена")).toHaveLength(1);
  });

  it("правой колонки и плашек внизу нет: игра видна в сцене", async () => {
    renderMyGames("/app", { library, active: playing });
    const stage = await screen.findByRole("region", {
      name: "Запущенная игра",
    });
    expect(within(stage).getByText("Ocarina of Time")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Вернуться в игру" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("the stage appears when the active stream emits a session started elsewhere", async () => {
    // `activeSessionAtom` — живой поток `session.watchActive` (сессия началась на другом
    // устройстве/вкладке): `Driver` пушит значение в уже смонтированный атом, как поток,
    // а не перерисовывает страницу.
    const apiRef: { set?: (v: SessionView | null) => void } = {};
    function Driver() {
      const setActive = useAtomSet(activeSessionAtom);
      apiRef.set = (v) => setActive(AsyncResult.success(v));
      return null;
    }
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/app"] }),
    });
    render(
      <RegistryProvider
        initialValues={[
          [meAtom, AsyncResult.success(user)],
          [libraryAtom, AsyncResult.success(library)],
          [recentAtom, AsyncResult.success([])],
          [activeSessionAtom, AsyncResult.success(null)],
        ]}
      >
        <Driver />
        <RouterProvider router={router} />
      </RegistryProvider>,
    );

    await screen.findByRole("heading", { name: /^Готовы к запуску/ });
    expect(
      screen.queryByRole("region", { name: "Запущенная игра" }),
    ).toBeNull();

    act(() => apiRef.set?.(playing));

    expect(
      await screen.findByRole("region", { name: "Запущенная игра" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Вернуться в игру" }),
    ).toBeTruthy();
  });
});

describe("Epic Games на MyGamesPage", () => {
  const linked = (
    patch: Partial<NonNullable<EpicStatus["account"]>> = {},
  ): EpicStatus => ({
    enabled: true,
    account: {
      displayName: "EpicHero",
      state: "ok",
      syncedAt: "2026-12-09T08:41:52.000Z",
      syncing: false,
      ...patch,
    },
  });
  const egsLibrary = (
    patch: Partial<Extract<LibraryView, { _tag: "Ready" }>> = {},
  ) =>
    ready(
      [
        entry({ appId: 620, name: "Portal 2", cloud: { _tag: "Ready" } }),
        entry({
          appId: 1800000011,
          name: "Hades",
          cloud: { _tag: "Ready" },
          coverUrl: "",
        }),
        entry({ appId: 1800000012, name: "Control", coverUrl: "" }),
      ],
      patch,
    );
  /** Открывает карточку под кнопкой Epic в шапке. */
  const epicPanel = async (button: RegExp | string = /^Epic\s*\d/) => {
    fireEvent.click(await screen.findByRole("button", { name: button }));
    return within(screen.getByRole("dialog", { name: "Epic Games" }));
  };
  const statValue = (panel: ReturnType<typeof within>, label: string) =>
    panel.getByText(label).nextElementSibling?.textContent;

  it("привязан — ник, «игр»/«готовы» только по играм EGS и «обновлено»", async () => {
    renderMyGames("/app", { library: egsLibrary(), epicStatus: linked() });
    const panel = await epicPanel();
    expect(panel.getByText("EpicHero")).toBeTruthy();
    expect(statValue(panel, "игр")).toBe("2");
    expect(statValue(panel, "готовы")).toBe("1");
    expect(statValue(panel, "обновлено")).not.toBe("—");
  });

  it("«Обновить библиотеку» вызывает epic.refresh", async () => {
    refreshEpicCalls = 0;
    renderMyGames("/app", { library: egsLibrary(), epicStatus: linked() });
    const panel = await epicPanel();
    await act(async () => {
      fireEvent.click(
        panel.getByRole("button", { name: "Обновить библиотеку" }),
      );
    });
    expect(refreshEpicCalls).toBe(1);
  });

  it("синхронизация Epic закончилась — статус перечитан, «обновлено» больше не прочерк", async () => {
    jest.useFakeTimers();
    try {
      renderMyGames("/app", {
        library: egsLibrary({ epic: { state: "ok", syncing: true } }),
        epicStatus: linked({ syncedAt: null, syncing: true }),
      });
      const panel = await epicPanel("Загружаем Epic…");
      expect(statValue(panel, "обновлено")).toBe("—");
      const initialStatusFetches = epicStatusFetchCount;

      // Фон закончил: библиотека и статус на сервере уже обновлены.
      currentLibrary = AsyncResult.success(
        egsLibrary({ epic: { state: "ok", syncing: false } }),
      );
      currentEpicStatus = AsyncResult.success(linked());
      act(() => {
        jest.advanceTimersByTime(3000);
      });

      expect(epicStatusFetchCount).toBe(initialStatusFetches + 1);
      expect(statValue(panel, "обновлено")).not.toBe("—");
    } finally {
      jest.useRealTimers();
    }
  });

  it("ещё не синхронизировали — в «обновлено» прочерк", async () => {
    renderMyGames("/app", {
      library: egsLibrary(),
      epicStatus: linked({ syncedAt: null }),
    });
    expect(statValue(await epicPanel(), "обновлено")).toBe("—");
  });

  it("пока идёт синхронизация Epic, «Обновить библиотеку» выключена", async () => {
    renderMyGames("/app", {
      library: egsLibrary({ epic: { state: "ok", syncing: true } }),
      epicStatus: linked(),
    });
    const button = (await epicPanel("Загружаем Epic…")).getByRole("button", {
      name: "Обновить библиотеку",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("выключенный магазин Epic — кнопки нет", async () => {
    renderMyGames("/app", {
      library: ready([
        entry({ appId: 1, name: "A", cloud: { _tag: "Ready" } }),
      ]),
      epicStatus: { enabled: false, account: null },
    });
    await screen.findByRole("heading", { name: /^Готовы к запуску/ });
    // Не по тексту: в `body` живут тосты других файлов.
    expect(screen.queryByRole("button", { name: /Epic/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Epic/ })).toBeNull();
  });

  it("не подключён — «Подключить Epic» ведёт в профиль", async () => {
    renderMyGames("/app", {
      library: ready([
        entry({ appId: 1, name: "A", cloud: { _tag: "Ready" } }),
      ]),
      epicStatus: { enabled: true, account: null },
    });
    const link = await screen.findByRole("link", {
      name: "Подключить Epic",
    });
    expect(link.getAttribute("href")).toBe("/app/profile");
  });

  it("подпись «Загружаем Epic…» идёт от library.epic.syncing, а не от epicStatusAtom", async () => {
    const egsEntry = entry({
      appId: 1800000001,
      name: "Alan Wake 2",
      cloud: { _tag: "Ready" },
      coverUrl: "",
    });
    renderMyGames("/app", {
      library: ready([egsEntry], { epic: { state: "ok", syncing: true } }),
      // `epicStatusAtom` говорит «не синхронизируется» — на этой странице он не
      // перезапрашивается, подпись не должна от него зависеть.
      epicStatus: {
        enabled: true,
        account: {
          displayName: "Player",
          state: "ok",
          syncedAt: null,
          syncing: false,
        },
      },
    });
    expect(await screen.findByText("Загружаем Epic…")).toBeTruthy();
  });

  it("epic.syncing — опрашивает библиотеку раз в 3 с и останавливается, когда синхронизация Epic закончилась", async () => {
    const egsEntry = entry({
      appId: 1800000008,
      name: "Alan Wake 2",
      cloud: { _tag: "Ready" },
      coverUrl: "",
    });
    const syncingLibrary = ready([egsEntry], {
      epic: { state: "ok", syncing: true },
    });
    const doneLibrary = ready([egsEntry], {
      epic: { state: "ok", syncing: false },
    });

    jest.useFakeTimers();
    try {
      renderMyGames("/app", {
        library: syncingLibrary,
        epicStatus: {
          enabled: true,
          account: {
            displayName: "Player",
            state: "ok",
            syncedAt: null,
            syncing: false,
          },
        },
      });
      expect(await screen.findByText("Загружаем Epic…")).toBeTruthy();
      // Первое чтение атома (`initialValues` только задаёт стартовое значение узла,
      // но для «читаемого» атома всё равно один раз строит и отбрасывает) — запросов
      // от опроса пока не было.
      const initialFetches = libraryFetchCount;

      act(() => {
        jest.advanceTimersByTime(3000);
      });
      expect(libraryFetchCount).toBe(initialFetches + 1);
      expect(screen.getByText("Загружаем Epic…")).toBeTruthy();

      // Следующий перезапрос «вернёт» syncing: false — опрос должен остановиться.
      currentLibrary = AsyncResult.success(doneLibrary);
      act(() => {
        jest.advanceTimersByTime(3000);
      });
      expect(libraryFetchCount).toBe(initialFetches + 2);
      expect(
        await screen.findByRole("button", { name: /^Epic\s*\d/ }),
      ).toBeTruthy();

      act(() => {
        jest.advanceTimersByTime(9000);
      });
      expect(libraryFetchCount).toBe(initialFetches + 2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("нужна повторная привязка Epic — отдельный раздел сетки", async () => {
    const egsEntry = entry({
      appId: 1800000002,
      name: "Control",
      cloud: { _tag: "Ready" },
      coverUrl: "",
    });
    renderMyGames("/app", {
      library: ready(
        [entry({ appId: 1, name: "A", cloud: { _tag: "Ready" } }), egsEntry],
        { epic: { state: "relink", syncing: false } },
      ),
      epicStatus: {
        enabled: true,
        account: {
          displayName: "Player",
          state: "relink",
          syncedAt: null,
          syncing: false,
        },
      },
    });
    expect(
      await screen.findByRole("heading", {
        name: /^Нужно переподключить Epic/,
      }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Игра: Control" })).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Переподключить Epic" })
        .getAttribute("href"),
    ).toBe("/app/profile");
  });

  it("закрытый Steam-профиль и повторная привязка Epic — EGS-игры в разделе «Нужно переподключить Epic»", async () => {
    const egsEntry = entry({
      appId: 1800000002,
      name: "Control",
      cloud: { _tag: "Ready" },
      coverUrl: "",
    });
    renderMyGames("/app", {
      library: {
        _tag: "Private",
        entries: [egsEntry],
        epic: { state: "relink", syncing: false },
      },
      epicStatus: {
        enabled: true,
        account: {
          displayName: "Player",
          state: "relink",
          syncedAt: null,
          syncing: false,
        },
      },
    });
    expect(
      await screen.findByText("Откройте „Сведения об играх“"),
    ).toBeTruthy();
    const heading = screen.getByRole("heading", {
      name: /^Нужно переподключить Epic/,
    });
    const section = heading.closest("section");
    expect(section).toBeTruthy();
    expect(
      within(section!).getByRole("link", { name: "Игра: Control" }),
    ).toBeTruthy();
    expect(within(section!).getByText("нужна повторная привязка")).toBeTruthy();
  });

  it("пустая библиотека Steam-пользователя — обычная подпись, даже если Epic включён", async () => {
    renderMyGames("/app", {
      library: ready([], { syncedAt: "2026-10-23T10:00:00.000Z" }),
      epicStatus: { enabled: true, account: null },
    });
    expect(await screen.findByText("В библиотеке пока нет игр")).toBeTruthy();
    expect(screen.queryByText("Подключите Steam или Epic Games")).toBeNull();
  });

  it("без Steam и с включённым Epic — «Подключите Steam или Epic Games»", async () => {
    renderMyGames("/app", {
      me: { ...user, steamId: null },
      library: ready([], { syncedAt: null, steamProfile: false }),
      epicStatus: { enabled: true, account: null },
    });
    expect(
      await screen.findByText("Подключите Steam или Epic Games"),
    ).toBeTruthy();
  });

  it("без Steam и с выключенным Epic — просто «Подключите Steam»", async () => {
    renderMyGames("/app", {
      me: { ...user, steamId: null },
      epicStatus: { enabled: false, account: null },
    });
    expect(await screen.findByText("Подключите Steam")).toBeTruthy();
    expect(screen.queryByText("Подключите Steam или Epic Games")).toBeNull();
  });
});

describe("смена фильтра при прокрутке", () => {
  const library = ready([
    entry({ appId: 1, name: "Balatro", cloud: { _tag: "Ready" } }),
  ]);
  const at = (box: Partial<DOMRect>) => () => box as DOMRect;

  async function clickReadyChip(listTop: number) {
    renderMyGames("/app", { library });
    const dock = await screen.findByTestId("filter-dock");
    const list = screen
      .getByRole("heading", { name: /^Готовы к запуску/ })
      .closest("section")!.parentElement!;
    dock.getBoundingClientRect = at({ bottom: 148 });
    list.getBoundingClientRect = at({ top: listTop });
    const scrollBy = spyOn(window, "scrollBy").mockImplementation(() => {});
    const scrollTo = spyOn(window, "scrollTo").mockImplementation(() => {});
    scrollTo.mockClear();
    try {
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Готовы к запуску" }),
        );
      });
      return {
        by: scrollBy.mock.calls.map(([options]) => options),
        to: scrollTo.mock.calls.length,
      };
    } finally {
      scrollBy.mockRestore();
      scrollTo.mockRestore();
    }
  }

  it("список под строкой поиска — подводим его начало, к верху страницы не прыгаем", async () => {
    const { by, to } = await clickReadyChip(-900);
    expect(by).toEqual([{ top: -1064, behavior: "instant" }] as never);
    expect(to).toBe(0);
  });

  it("начало списка и так видно — прокрутка не меняется", async () => {
    const { by, to } = await clickReadyChip(620);
    expect(by).toEqual([]);
    expect(to).toBe(0);
  });
});
