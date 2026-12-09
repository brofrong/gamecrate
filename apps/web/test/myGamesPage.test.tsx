// «Мои игры» (`/app`) целиком: секции по статусу облака, «Нужен вход в Steam» без
// облачного профиля, поиск скрывает «Запускал недавно» и фильтрует секции, Private/
// `steamId: null`/заголовочная строка со сводкой.
//
// `../src/rpc` открывает реальный WebSocket, поэтому он подменяется целиком через
// `mock.module` — глобально на весь прогон `bun test` для этого модуля (любой импорт
// `../src/rpc`/`@/rpc`, в этом файле или в другом, получает эту подмену). Все имена
// настоящего `rpc.ts` даёт `rpcStub()` (`moduleStubs.ts`), поверх — атомы этого файла.
// Сами данные (`meAtom`, `libraryAtom`, ...) — простые писуемые атомы (`Atom.make`),
// их значение на каждый тест задаёт `RegistryProvider` через `initialValues` — так
// тесты не делят состояние между собой, хотя атомы создаются один раз на файл.
import { describe, expect, it, jest } from "bun:test";
import type {
  CurrentUserShape,
  EpicStatus,
  LibraryEntry,
  LibraryView,
  RecentEntry,
  SessionView,
} from "@cg/rpc";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Cause, Effect, Option } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import { mock } from "bun:test";
import { rpcStub } from "./moduleStubs";

const meAtom = Atom.make(
  AsyncResult.initial<CurrentUserShape, { readonly _tag: string }>(),
);
// `libraryAtom` — читаемый (derived) атом, не атом-значение: `renderMyGames` всё
// равно задаёт его стартовое значение через `initialValues` (как раньше), но
// `usePolling`/`useAtomRefresh` у атома-значения просто не пересчитывают его —
// `refresh()` на нём no-op. Чтобы тест опроса (`epic.syncing`) мог проверить, что
// опрос реально перезапрашивает библиотеку, `refresh()` должен пересчитать функцию
// и вернуть то, что сейчас лежит в `currentLibrary`; `libraryFetchCount` считает,
// сколько раз это произошло. ВАЖНО: `effect`'s `AtomRegistry` всё равно один раз
// вызывает и эту функцию при самом первом чтении атома (чтобы решить, остаётся ли
// узел «stale»), даже когда стартовое значение задано через `initialValues` — её
// результат в этом случае просто отбрасывается в пользу засеянного значения, но
// счётчик уже увеличивается. Поэтому «запросов пока 0» после первого рендера
// неверно — после монтирования `libraryFetchCount` уже 1.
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
type Active = AsyncResult.AsyncResult<SessionView | null, { readonly _tag: string }>;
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

const errorTag = (cause: Cause.Cause<{ readonly _tag: string }>) =>
  Option.getOrUndefined(
    Option.map(Cause.findErrorOption(cause), (error) => error._tag),
  );
const resultErrorTag = <A, E extends { readonly _tag: string }>(
  result: AsyncResult.AsyncResult<A, E>,
) => (AsyncResult.isFailure(result) ? errorTag(result.cause) : undefined);

mock.module("../src/rpc", () => ({
  ...rpcStub(),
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
  errorTag,
  resultErrorTag,
}));

// `appIndexRoute.component` (routes/app.tsx) уже указывает на `MyGamesPage` — роутер
// рендерит её сам, импортировать компонент напрямую не нужно.
const {
  appRoute,
  appIndexRoute,
  appTrendingRoute,
  appCrateRoute,
  appTimeRoute,
} = await import("../src/routes/app");
const { rootRoute } = await import("../src/routes/__root");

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
    expect(screen.getByText("Hades")).toBeTruthy();
    expect(screen.queryByText("Elden Ring")).toBeNull();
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
    expect(screen.getByText(/^1 игр · 1 готовы/)).toBeTruthy();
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

  it("без Steam: «Подключите Steam» и ссылка на «Из ящика», своей игры в сетке нет", async () => {
    renderMyGames("/app", {
      me: { ...user, steamId: null },
      library: ready([soh], { syncedAt: null, steamProfile: false }),
    });
    expect(await screen.findByText("Подключите Steam")).toBeTruthy();
    const hint = screen.getByRole("link", {
      name: /Без Steam можно играть в играх «Из ящика»/,
    });
    expect(hint.getAttribute("href")).toBe("/app/crate");
    expect(
      screen.queryByRole("link", { name: "Игра: Ocarina of Time" }),
    ).toBeNull();
  });

  it("без Steam и без открытых своих игр ссылки на «Из ящика» нет", async () => {
    renderMyGames("/app", {
      me: { ...user, steamId: null },
      library: ready([], { syncedAt: null, steamProfile: false }),
    });
    expect(await screen.findByText("Подключите Steam")).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: /Без Steam можно играть/ }),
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
    const portal = entry({ appId: 620, name: "Portal 2", cloud: { _tag: "Ready" } });
    const hades = entry({
      appId: 1800000007,
      name: "Hades",
      cloud: { _tag: "Ready" },
      coverUrl: "",
    });
    renderMyGames("/app?store=epic", { library: ready([portal, hades]) });
    expect(await screen.findByRole("link", { name: "Игра: Hades" })).toBeTruthy();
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

  it("чип «Играть бесплатно» ведёт на «Из ящика»", async () => {
    renderMyGames("/app", { library: ready([soh]) });
    const chip = await screen.findByRole("link", { name: "Играть бесплатно" });
    expect(chip.getAttribute("href")).toBe("/app/crate");
  });

  it("одна строка поиска и одна кнопка «Фильтры» на всех экранах, без отдельных иконок в шапке", async () => {
    renderMyGames("/app", { library: ready([entry({ appId: 1, name: "A" })]) });
    const input = await screen.findByLabelText("Найти игру");
    expect(screen.getAllByRole("button", { name: /Фильтры/ })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Поиск" })).toBeNull();
    // Строка поиска не прячется на телефоне (раньше её оборачивал `hidden md:flex`).
    const wrapper =
      input.closest("div")?.parentElement?.parentElement?.parentElement;
    expect(Array.from(wrapper?.classList ?? [])).not.toContain("hidden");
  });

  it("на узком экране кнопка «Фильтры» открывает шторку", async () => {
    // Узкий экран — подменой `matchMedia` (исходный вернёт `test/setup.ts`).
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes("max-width"),
      }) as MediaQueryList) as typeof window.matchMedia;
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
    expect(
      await screen.findByText(/148 игр · 12 готовы · обновлено/),
    ).toBeTruthy();
  });
});

describe("активная сессия в узком окне и на планшете", () => {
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

  it("плашка «Вернуться» закреплена внизу экрана — от md до xl", async () => {
    renderMyGames("/app", { library, active: playing });
    await screen.findByRole("heading", { name: /^Готовы к запуску/ });
    const bar = screen.getByTestId("tablet-session");
    for (const name of ["fixed", "hidden", "md:block", "xl:hidden"])
      expect(bar.classList.contains(name)).toBe(true);
    expect(within(bar).getByText("Ocarina of Time")).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Вернуться" })).toBeTruthy();
  });

  it("без активной сессии плашки нет", async () => {
    renderMyGames("/app", { library });
    await screen.findByRole("heading", { name: /^Готовы к запуску/ });
    expect(screen.queryByTestId("tablet-session")).toBeNull();
  });

  it("активная сессия EGS не запрашивает Steam CDN для обложки", async () => {
    const egsPlaying: SessionView = {
      ...playing,
      appId: 1800000007,
      gameName: "Alan Wake 2",
    };
    renderMyGames("/app", { library, active: egsPlaying });
    const bar = await screen.findByTestId("tablet-session");
    expect(within(bar).getByText("Alan Wake 2")).toBeTruthy();
    expect(bar.querySelector('img[src*="steamstatic.com"]')).toBeNull();
  });

  it("session card appears when the active stream emits a session started elsewhere", async () => {
    // `activeSessionAtom` — живой поток `session.watchActive`: сервер сам присылает
    // новое значение (сессия началась на другом устройстве/вкладке) без ручного
    // перезапроса. `Driver` ниже имитирует именно это — пушит новое значение в уже
    // смонтированный атом, как это сделал бы поток, а не перерисовывает страницу.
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
    expect(screen.queryByRole("heading", { name: "Сессия" })).toBeNull();

    act(() => apiRef.set?.(playing));

    expect(
      await screen.findByRole("heading", { name: "Сессия" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Вернуться в игру" }),
    ).toBeTruthy();
  });
});

describe("панель Epic Games на MyGamesPage", () => {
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
  const egsLibrary = (patch: Partial<Extract<LibraryView, { _tag: "Ready" }>> = {}) =>
    ready(
      [
        entry({ appId: 620, name: "Portal 2", cloud: { _tag: "Ready" } }),
        entry({ appId: 1800000011, name: "Hades", cloud: { _tag: "Ready" }, coverUrl: "" }),
        entry({ appId: 1800000012, name: "Control", coverUrl: "" }),
      ],
      patch,
    );
  const epicPanel = async () => {
    const heading = await screen.findByRole("heading", { name: /Epic Games/ });
    const section = heading.closest("section");
    if (section === null) throw new Error("панель Epic не в <section>");
    return within(section);
  };
  const statValue = (panel: ReturnType<typeof within>, label: string) =>
    panel.getByText(label).nextElementSibling?.textContent;

  it("привязан — ник, «игр»/«готовы» только по играм EGS и «синхр.»", async () => {
    renderMyGames("/app", { library: egsLibrary(), epicStatus: linked() });
    const panel = await epicPanel();
    expect(panel.getByText("EpicHero")).toBeTruthy();
    expect(statValue(panel, "игр")).toBe("2");
    expect(statValue(panel, "готовы")).toBe("1");
    expect(statValue(panel, "синхр.")).not.toBe("—");
  });

  it("«Обновить библиотеку» вызывает epic.refresh", async () => {
    refreshEpicCalls = 0;
    renderMyGames("/app", { library: egsLibrary(), epicStatus: linked() });
    const panel = await epicPanel();
    await act(async () => {
      fireEvent.click(panel.getByRole("button", { name: "Обновить библиотеку" }));
    });
    expect(refreshEpicCalls).toBe(1);
  });

  it("синхронизация Epic закончилась — статус перечитан, «синхр.» больше не прочерк", async () => {
    jest.useFakeTimers();
    try {
      renderMyGames("/app", {
        library: egsLibrary({ epic: { state: "ok", syncing: true } }),
        epicStatus: linked({ syncedAt: null, syncing: true }),
      });
      const panel = await epicPanel();
      expect(statValue(panel, "синхр.")).toBe("—");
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
      expect(statValue(panel, "синхр.")).not.toBe("—");
    } finally {
      jest.useRealTimers();
    }
  });

  it("ещё не синхронизировали — в «синхр.» прочерк", async () => {
    renderMyGames("/app", {
      library: egsLibrary(),
      epicStatus: linked({ syncedAt: null }),
    });
    expect(statValue(await epicPanel(), "синхр.")).toBe("—");
  });

  it("пока идёт синхронизация Epic, «Обновить библиотеку» выключена", async () => {
    renderMyGames("/app", {
      library: egsLibrary({ epic: { state: "ok", syncing: true } }),
      epicStatus: linked(),
    });
    const button = (await epicPanel()).getByRole("button", {
      name: "Обновить библиотеку",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("не подключён — кнопки «Обновить библиотеку» в панели Epic нет", async () => {
    renderMyGames("/app", {
      library: egsLibrary(),
      epicStatus: { enabled: true, account: null },
    });
    expect(
      (await epicPanel()).queryByRole("button", { name: "Обновить библиотеку" }),
    ).toBeNull();
  });

  it("выключенный магазин Epic — панели нет", async () => {
    renderMyGames("/app", {
      library: ready([entry({ appId: 1, name: "A", cloud: { _tag: "Ready" } })]),
      epicStatus: { enabled: false, account: null },
    });
    await screen.findByRole("heading", { name: /^Готовы к запуску/ });
    expect(screen.queryByText("Epic Games")).toBeNull();
  });

  it("не подключён — «Подключить Epic Games» ведёт в профиль", async () => {
    renderMyGames("/app", {
      library: ready([entry({ appId: 1, name: "A", cloud: { _tag: "Ready" } })]),
      epicStatus: { enabled: true, account: null },
    });
    const link = await screen.findByRole("link", {
      name: "Подключить Epic Games",
    });
    expect(link.getAttribute("href")).toBe("/profile");
  });

  it("лейбл «Загружаем библиотеку Epic…» идёт от library.epic.syncing, а не от epicStatusAtom", async () => {
    const egsEntry = entry({
      appId: 1800000001,
      name: "Alan Wake 2",
      cloud: { _tag: "Ready" },
      coverUrl: "",
    });
    renderMyGames("/app", {
      library: ready([egsEntry], { epic: { state: "ok", syncing: true } }),
      // `epicStatusAtom` говорит «не синхронизируется» — на этой странице он не
      // перезапрашивается, лейбл не должен от него зависеть.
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
    expect(
      await screen.findByText("Загружаем библиотеку Epic…"),
    ).toBeTruthy();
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
      // Заголовок панели Epic — скоуп для «Привязан», иначе находим и бейдж Steam.
      const epicHeading = await screen.findByRole("heading", {
        name: /Epic Games/,
      });
      expect(within(epicHeading).getByText("Загружаем библиотеку Epic…")).toBeTruthy();
      // Первое чтение атома (`initialValues` только задаёт стартовое значение узла,
      // но для «читаемого» атома всё равно один раз строит и отбрасывает) — запросов
      // от опроса пока не было.
      const initialFetches = libraryFetchCount;

      act(() => {
        jest.advanceTimersByTime(3000);
      });
      expect(libraryFetchCount).toBe(initialFetches + 1);
      expect(within(epicHeading).getByText("Загружаем библиотеку Epic…")).toBeTruthy();

      // Следующий перезапрос «вернёт» syncing: false — опрос должен остановиться.
      currentLibrary = AsyncResult.success(doneLibrary);
      act(() => {
        jest.advanceTimersByTime(3000);
      });
      expect(libraryFetchCount).toBe(initialFetches + 2);
      await within(epicHeading).findByText("Привязан");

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
    expect(
      screen.getByRole("link", { name: "Игра: Control" }),
    ).toBeTruthy();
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
