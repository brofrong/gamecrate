// Клиент RPC открывает реальный WebSocket, поэтому RPC подменяется через `mockRpc`
// (`moduleStubs.ts`). Значения атомов на каждый тест — через `RegistryProvider`.
import { describe, expect, it, spyOn } from "bun:test";
import {
  accessDeniedReason,
  type CurrentUserShape,
  type GameView,
  type LibraryView,
  type RecentEntry,
  type SessionView,
} from "@cg/rpc";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Cause, Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import { toast } from "sonner";
import { testRouter } from "../../router";
import { mockRpc } from "../../moduleStubs";

const meAtom = Atom.make(
  AsyncResult.initial<CurrentUserShape, { readonly _tag: string }>(),
);
const libraryAtom = Atom.make(
  AsyncResult.initial<LibraryView, { readonly _tag: string }>(),
);
const recentAtom = Atom.make(
  AsyncResult.initial<ReadonlyArray<RecentEntry>, { readonly _tag: string }>(),
);
const activeSessionAtom = Atom.make(
  AsyncResult.initial<SessionView | null, { readonly _tag: string }>(),
);
const gameAtom = Atom.family((_appId: number) =>
  Atom.make(AsyncResult.initial<GameView, { readonly _tag: string }>()),
);
const providersAtom = Atom.make(AsyncResult.initial());
const trendingAtom = Atom.make(AsyncResult.initial());
const adminPingAtom = Atom.make(AsyncResult.initial());
const sessionSettingsAtom = Atom.make(AsyncResult.initial());
const timeSummaryAtom = Atom.family((_month: string) =>
  Atom.make(AsyncResult.success({ totalMinutes: 0, byGame: [], sessions: [] })),
);
const sessionWatchAtom = Atom.family((_sessionId: string) =>
  Atom.make(AsyncResult.initial()),
);
// По умолчанию «Играть» всегда успешен; тест ошибки `usePlaySession.onPlay` (ниже)
// на время своего прогона подставляет сюда ошибку и возвращает `null` в `finally`,
// чтобы не задеть остальные тесты файла.
let startSessionFailure: { readonly _tag: string } | null = null;
let startSessionCalls = 0;
const startSessionAtom = Atom.fn((_arg: unknown) => {
  startSessionCalls += 1;
  return startSessionFailure !== null
    ? Effect.fail(startSessionFailure)
    : Effect.succeed({ id: "stub-session" });
});
const refreshLibraryAtom = Atom.fn(() =>
  Effect.succeed({
    _tag: "Ready",
    entries: [],
    syncedAt: null,
    steamProfile: true,
  } as LibraryView),
);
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

const wanted: Array<number> = [];

mockRpc(() => ({
  wantedAtom: Atom.fn((arg: { payload: { appId: number } }) =>
    Effect.sync(() => {
      wanted.push(arg.payload.appId);
    }),
  ),
  meAtom,
  providersAtom,
  libraryAtom,
  refreshLibraryAtom,
  refreshLibraryArgs: { payload: undefined, reactivityKeys: ["library"] },
  recentAtom,
  trendingAtom,
  timeSummaryAtom,
  gameAtom,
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

const { GamePage } =
  await import("../../../src/features/library/game/GamePage");
const { appRoute, appIndexRoute, appGameRoute } =
  await import("../../../src/routes/app");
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

const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

const details: NonNullable<GameView["details"]> = {
  shortDescription: "Собери отряд и вернись в Забытые Королевства.",
  aboutTheGame: "<p>Длинное описание.</p>",
  developers: ["Larian Studios"],
  publishers: ["Larian Studios"],
  genres: ["Ролевые игры", "Приключенческие игры"],
  releaseDate: "3 авг. 2023 г.",
  metacriticScore: 96,
  metacriticUrl: "https://www.metacritic.com/game/pc/baldurs-gate-3",
  controllerSupport: "full",
  linux: false,
  achievementsTotal: 54,
  screenshots: [],
  movies: [],
};

/** Сессия другой игры. */
const playing: SessionView = {
  id: "old-session",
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
  playedSeconds: 60,
  previousPlayedAt: null,
  createdAt: "2026-12-07T09:00:00.000Z",
  queue: null,
  limit: null,
  stopRequested: false,
  installExpected: false,
  streamToken: null,
  steamDialog: null,
};

const view = (patch: Partial<GameView> = {}): GameView => ({
  appId: 1086940,
  name: "Baldur's Gate 3",
  coverUrl: "https://example.com/cover.jpg",
  cloud: { _tag: "Ready" },
  protonTier: "platinum",
  inLibrary: true,
  playtimeMinutes: 2460,
  sizeBytes: 122 * 2 ** 30,
  lastSession: { id: "s1", startedAt: yesterday, minutes: 80 },
  sessions: [
    { id: "s1", startedAt: yesterday, minutes: 80 },
    { id: "s0", startedAt: "2026-01-05T10:00:00.000Z", minutes: 125 },
  ],
  details,
  achievements: { _tag: "None" },
  available: true,
  own: null,
  ...patch,
});

function renderGame(
  result: AsyncResult.AsyncResult<GameView, { readonly _tag: string }>,
  appId = 1086940,
) {
  render(
    <RegistryProvider
      initialValues={[
        [gameAtom(appId), result],
        [activeSessionAtom, AsyncResult.success(null)],
      ]}
    >
      <RouterProvider router={testRouter(<GamePage appId={appId} />)} />
    </RegistryProvider>,
  );
}

/** Своя игра (SoH): без Steam-данных, с описанием, управлением и источником. */
const ownView = (): GameView =>
  view({
    appId: 1900000001,
    name: "The Legend of Zelda: Ocarina of Time",
    coverUrl: "/own-games/1900000001/cover.jpg",
    protonTier: "pending",
    sizeBytes: null,
    details: null,
    achievements: { _tag: "None" },
    own: {
      description:
        "Приключение Линка в Хайруле.\n\nЭто <b>фанатский</b> ПК-порт.",
      controls: [
        { action: "Движение", keyboard: "W A S D", gamepad: "Левый стик" },
        { action: "Меч (B)", keyboard: "C", gamepad: "B" },
      ],
      source: {
        label: "Ship of Harkinian (HarbourMasters)",
        url: "https://www.shipofharkinian.com",
      },
      screenshots: [
        "/own-games/1900000001/shot-1.jpg",
        "/own-games/1900000001/shot-2.jpg",
      ],
      published: true,
    },
  });

describe("GamePage", () => {
  it("renders hero with name, cloud chip, proton, hours, last session and «Играть»", async () => {
    renderGame(AsyncResult.success(view()));
    expect(
      await screen.findByRole("heading", { name: "Baldur's Gate 3" }),
    ).toBeTruthy();
    expect(screen.getByText("В облаке")).toBeTruthy();
    expect(screen.getByText("ProtonDB: platinum")).toBeTruthy();
    expect(screen.getByText("41 ч сыграно")).toBeTruthy();
    expect(screen.getByText("последний запуск: вчера, 1 ч 20 м")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Играть: Baldur's Gate 3" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "← Мои игры" }).getAttribute("href"),
    ).toBe("/app");
  });

  it("«Играть» shows «Доступ закрыт» when the user is blocked (usePlaySession.onPlay)", async () => {
    const toastError = spyOn(toast, "error").mockImplementation(
      () => "" as never,
    );
    startSessionFailure = { _tag: "AccessDenied" };
    try {
      renderGame(AsyncResult.success(view()));
      const play = await screen.findByRole("button", {
        name: "Играть: Baldur's Gate 3",
      });
      fireEvent.click(play);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(accessDeniedReason);
      });
    } finally {
      startSessionFailure = null;
      toastError.mockRestore();
    }
  });

  it("play on a finishing session goes to the launch wait", async () => {
    // Прошлая сессия (другой игры) уже завершается: `session.start` вернул бы её же —
    // «Играть» ведёт на `/launch/<appId>`, где новая игра дождётся конца прошлой.
    const finishing: SessionView = { ...playing, stopRequested: true };
    startSessionCalls = 0;
    const router = testRouter(<GamePage appId={1086940} />);
    render(
      <RegistryProvider
        initialValues={[
          [gameAtom(1086940), AsyncResult.success(view())],
          [activeSessionAtom, AsyncResult.success(finishing)],
        ]}
      >
        <RouterProvider router={router} />
      </RegistryProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Играть: Baldur's Gate 3" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/launch/1086940"),
    );
    expect(startSessionCalls).toBe(0);
  });

  describe("предупреждение перед запуском", () => {
    const risky = (patch: Partial<GameView> = {}) =>
      view({ risk: { _tag: "AntiCheat", names: ["Vanguard"] }, ...patch });
    const clickPlay = async (name = "Играть: Baldur's Gate 3") =>
      fireEvent.click(await screen.findByRole("button", { name }));

    it("античит: строка на странице, «Играть» сначала спрашивает", async () => {
      startSessionCalls = 0;
      renderGame(AsyncResult.success(risky()));
      expect(await screen.findByText(/Vanguard/)).toBeTruthy();
      expect(screen.queryByRole("alertdialog")).toBeNull();

      await clickPlay();
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog.textContent).toContain("Скорее всего, не заработает");
      expect(dialog.textContent).toContain("Античит Vanguard в этой игре");
      expect(startSessionCalls).toBe(0);

      fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(startSessionCalls).toBe(0);
    });

    it("«Всё равно запустить» запускает; спрашиваем и перед установкой", async () => {
      startSessionCalls = 0;
      renderGame(AsyncResult.success(risky({ cloud: { _tag: "Missing" } })));
      await clickPlay("Установить: Baldur's Gate 3");
      fireEvent.click(
        await screen.findByRole("button", { name: "Всё равно запустить" }),
      );
      await waitFor(() => expect(startSessionCalls).toBe(1));
    });

    it("borked: причина — отзывы ProtonDB", async () => {
      renderGame(
        AsyncResult.success(
          view({ protonTier: "borked", risk: { _tag: "Borked" } }),
        ),
      );
      await clickPlay();
      expect((await screen.findByRole("alertdialog")).textContent).toContain(
        "По отзывам на ProtonDB",
      );
    });

    it("несколько античитов — во множественном числе", async () => {
      renderGame(
        AsyncResult.success(
          risky({
            risk: { _tag: "AntiCheat", names: ["BattlEye", "FairFight"] },
          }),
        ),
      );
      expect(
        await screen.findByText(
          /Античиты BattlEye и FairFight в этой игре не поддерживают/,
        ),
      ).toBeTruthy();
    });

    it("кнопка «Играть» пропала при открытом окне — само оно не возвращается", async () => {
      let update!: (game: GameView) => void;
      const liveGame = gameAtom(1086940) as Atom.Writable<
        AsyncResult.AsyncResult<GameView, { readonly _tag: string }>
      >;
      const Page = () => {
        const set = useAtomSet(liveGame);
        update = (game) => set(AsyncResult.success(game));
        return <GamePage appId={1086940} />;
      };
      render(
        <RegistryProvider
          initialValues={[
            [gameAtom(1086940), AsyncResult.success(risky())],
            [activeSessionAtom, AsyncResult.success(null)],
          ]}
        >
          <RouterProvider router={testRouter(<Page />)} />
        </RegistryProvider>,
      );
      await clickPlay();
      await screen.findByRole("alertdialog");

      act(() => update(risky({ available: false })));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      act(() => update(risky()));
      await screen.findByRole("button", { name: "Играть: Baldur's Gate 3" });
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    it("без риска запуск сразу", async () => {
      startSessionCalls = 0;
      renderGame(AsyncResult.success(view()));
      await clickPlay();
      await waitFor(() => expect(startSessionCalls).toBe(1));
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
  });

  it("unavailable game: «Играть» disabled with the no-server reason", async () => {
    renderGame(AsyncResult.success(view({ available: false })));
    const play = await screen.findByRole("button", {
      name: "Играть: Baldur's Gate 3",
    });
    expect(play.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getAllByText("Сейчас нет подходящего сервера").length,
    ).toBeGreaterThan(0);
  });

  it("«Установить» for a missing game", async () => {
    renderGame(
      AsyncResult.success(
        view({ cloud: { _tag: "Missing" }, sizeBytes: null }),
      ),
    );
    expect(
      await screen.findByRole("button", {
        name: "Установить: Baldur's Gate 3",
      }),
    ).toBeTruthy();
    expect(screen.getAllByText("не установлена").length).toBeGreaterThan(0);
  });

  it("no play button and no sessions panel for a game not in library", async () => {
    renderGame(
      AsyncResult.success(
        view({
          inLibrary: false,
          playtimeMinutes: 0,
          sessions: [],
          lastSession: null,
        }),
      ),
    );
    await screen.findByRole("heading", { name: "Baldur's Gate 3" });
    expect(
      screen.queryByRole("button", { name: /Baldur's Gate 3$/ }),
    ).toBeNull();
    expect(screen.queryByText("Мои сессии")).toBeNull();
    expect(screen.queryByText(/сыграно/)).toBeNull();
  });

  const notOwned = (patch: Partial<GameView> = {}) =>
    view({
      inLibrary: false,
      playtimeMinutes: 0,
      sessions: [],
      lastSession: null,
      store: {
        capsuleUrl: null,
        headerUrl: null,
        heroUrl: "https://steam/hash/library_hero.jpg",
        shortDescription: "",
        price: {
          _tag: "Paid",
          text: "1299 ₽",
          fullText: null,
          discountPercent: 0,
        },
        reviewPercent: null,
        clip: null,
      },
      ...patch,
    });

  it("игры нет в библиотеке — кнопка покупки в Steam и возврат в «В тренде»", async () => {
    renderGame(AsyncResult.success(notOwned()));
    const buy = await screen.findAllByRole("link", {
      name: "Купить в Steam за 1299 ₽",
    });
    expect(buy[0]?.getAttribute("href")).toBe(
      "https://store.steampowered.com/app/1086940",
    );
    wanted.length = 0;
    if (buy[0]) fireEvent.click(buy[0]);
    expect(wanted).toEqual([1086940]);
    expect(
      screen.getByRole("link", { name: "← В тренде" }).getAttribute("href"),
    ).toBe("/app/trending");
    expect(screen.getByText(/Этой игры у тебя нет/)).toBeTruthy();
  });

  it("не предлагает купить игру, которую не пустит античит", async () => {
    renderGame(
      AsyncResult.success(
        notOwned({ risk: { _tag: "AntiCheat", names: ["BattlEye"] } }),
      ),
    );
    await screen.findByText(/Античит BattlEye/);
    expect(screen.queryByRole("link", { name: /^Купить/ })).toBeNull();
  });

  it("renders facts and compat from details", async () => {
    renderGame(AsyncResult.success(view()));
    await screen.findByRole("heading", { name: "Baldur's Gate 3" });
    expect(screen.getByText("Larian Studios")).toBeTruthy();
    expect(screen.getByText("3 авг. 2023 г.")).toBeTruthy();
    expect(screen.getByText("Ролевые игры, Приключенческие игры")).toBeTruthy();
    expect(screen.getByRole("link", { name: "96" }).getAttribute("href")).toBe(
      "https://www.metacritic.com/game/pc/baldurs-gate-3",
    );
    expect(
      screen
        .getByRole("link", { name: "Открыть в Steam ↗" })
        .getAttribute("href"),
    ).toBe("https://store.steampowered.com/app/1086940");
    expect(screen.getByText("установлена, 122.0 ГБ")).toBeTruthy();
    expect(screen.getByText("полная поддержка")).toBeTruthy();
    expect(screen.getByText("Работает идеально")).toBeTruthy();
    expect(screen.queryByText("Linux")).toBeNull();
  });

  it("without details still renders hero, compat, «Открыть в Steam» and the notice", async () => {
    renderGame(AsyncResult.success(view({ details: null })));
    await screen.findByRole("heading", { name: "Baldur's Gate 3" });
    expect(screen.getByText("Steam не дал описание этой игры")).toBeTruthy();
    expect(screen.getByText("установлена, 122.0 ГБ")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Открыть в Steam ↗" }),
    ).toBeTruthy();
    expect(screen.queryByText("Геймпад")).toBeNull();
  });

  it("about panel shows «Читать дальше» for long text and expands", async () => {
    const long = `<p>${"Очень длинное описание игры. ".repeat(40)}</p>`;
    renderGame(
      AsyncResult.success(
        view({ details: { ...details, aboutTheGame: long } }),
      ),
    );
    // Два заголовка «Об игре» (описание и факты) — ждём текст описания.
    await screen.findByText("Собери отряд и вернись в Забытые Королевства.");
    fireEvent.click(screen.getByRole("button", { name: "Читать дальше" }));
    expect(screen.getByRole("button", { name: "Свернуть" })).toBeTruthy();
  });

  it("short about text has no «Читать дальше»", async () => {
    renderGame(AsyncResult.success(view()));
    await screen.findByRole("heading", { name: "Baldur's Gate 3" });
    expect(screen.queryByRole("button", { name: "Читать дальше" })).toBeNull();
  });

  it("GameNotFound → «Этой игры нет в твоей библиотеке»", async () => {
    renderGame(AsyncResult.failure(Cause.fail({ _tag: "GameNotFound" })));
    expect(
      await screen.findByText("Этой игры нет в твоей библиотеке"),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "К моим играм" }).getAttribute("href"),
    ).toBe("/app");
  });

  it("sessions panel lists sessions; empty → notice", async () => {
    renderGame(AsyncResult.success(view()));
    await screen.findByText("Мои сессии");
    expect(screen.getByText("2 ч 5 м")).toBeTruthy();
    expect(screen.getByText("5 янв")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "все сессии →" }).getAttribute("href"),
    ).toBe("/app/time");
  });

  it("empty sessions → «Ты ещё не запускал эту игру в облаке»", async () => {
    renderGame(AsyncResult.success(view({ sessions: [], lastSession: null })));
    expect(
      await screen.findByText("Ты ещё не запускал эту игру в облаке"),
    ).toBeTruthy();
    expect(screen.queryByText(/последний запуск/)).toBeNull();
  });
});

describe("GamePage: own game", () => {
  it("own game page shows controls, fan-port note and no ProtonDB/achievements", async () => {
    // Достижения «Private» показали бы панель у Steam-игры — у своей её нет вовсе.
    renderGame(
      AsyncResult.success({ ...ownView(), achievements: { _tag: "Private" } }),
      1900000001,
    );
    await screen.findByRole("heading", {
      name: "The Legend of Zelda: Ocarina of Time",
    });
    // Описание — абзацами, как текст (без HTML).
    expect(screen.getByText("Приключение Линка в Хайруле.").tagName).toBe("P");
    expect(screen.getByText("Это <b>фанатский</b> ПК-порт.").tagName).toBe("P");
    // «Управление»: действие, клавиатура, геймпад.
    const controls = screen.getByRole("table", { name: "Управление" });
    expect(controls.textContent).toContain("Действие");
    expect(controls.textContent).toContain("Клавиатура");
    expect(controls.textContent).toContain("Геймпад");
    const row = screen.getByRole("row", { name: /Движение/ });
    expect(row.textContent).toContain("W A S D");
    expect(row.textContent).toContain("Левый стик");
    // «Фанатский ПК-порт» со ссылкой на проект.
    expect(screen.getByText("Фанатский ПК-порт")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Ship of Harkinian (HarbourMasters) ↗" })
        .getAttribute("href"),
    ).toBe("https://www.shipofharkinian.com");
    // Скриншоты — наши, клик открывает лайтбокс.
    fireEvent.click(screen.getByRole("button", { name: "Скриншот 2" }));
    expect(
      screen
        .getByRole("dialog", { name: "Скриншот 2 из 2" })
        .querySelector("img")
        ?.getAttribute("src"),
    ).toBe("/own-games/1900000001/shot-2.jpg");
    // Ни Steam, ни ProtonDB, ни достижений.
    expect(screen.queryByText(/ProtonDB/)).toBeNull();
    expect(screen.queryByText("Совместимость")).toBeNull();
    expect(screen.queryByText("Достижения")).toBeNull();
    expect(screen.queryByText("Открыть в Steam ↗")).toBeNull();
    expect(screen.queryByText("Steam не дал описание этой игры")).toBeNull();
    // Кнопка «Играть» и сессии — как у Steam-игры.
    expect(
      screen.getAllByRole("button", {
        name: "Играть: The Legend of Zelda: Ocarina of Time",
      }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Мои сессии")).toBeTruthy();
  });

  it("неопубликованная своя игра (видит только админ) помечена «Скрыта от игроков»", async () => {
    const base = ownView();
    if (base.own === null) throw new Error("own");
    renderGame(
      AsyncResult.success({ ...base, own: { ...base.own, published: false } }),
      1900000001,
    );
    await screen.findByRole("heading", {
      name: "The Legend of Zelda: Ocarina of Time",
    });
    expect(screen.getByText("Скрыта от игроков")).toBeTruthy();
  });

  it("опубликованная своя игра без пометки «Скрыта от игроков»", async () => {
    renderGame(AsyncResult.success(ownView()), 1900000001);
    await screen.findByRole("heading", {
      name: "The Legend of Zelda: Ocarina of Time",
    });
    expect(screen.queryByText("Скрыта от игроков")).toBeNull();
  });
});

/** Игра EGS: без Steam-данных, с описанием и разработчиком от Epic. */
const egsView = (): GameView =>
  view({
    appId: 1_800_000_001,
    name: "Hades II",
    coverUrl: "/egs-games/1800000001/cover.jpg",
    protonTier: "pending",
    sizeBytes: null,
    details: null,
    achievements: { _tag: "None" },
    own: null,
    egs: {
      appName: "ChimeraGame",
      developer: "Supergiant Games",
      description: "Сразись с Хроносом.\n\nПродолжение Hades.",
      heroUrl: null,
      notRunnable: null,
    },
  });

describe("GamePage: EGS game", () => {
  it("GamePage for EGS shows Epic mark and no achievements", async () => {
    renderGame(
      AsyncResult.success({ ...egsView(), achievements: { _tag: "Private" } }),
      1_800_000_001,
    );
    await screen.findByRole("heading", { name: "Hades II" });
    // Чип-отметка Epic Games Store в шапке.
    expect(screen.getByText("Epic Games Store")).toBeTruthy();
    // Описание — абзацами от Epic, разработчик — в фактах.
    expect(screen.getByText("Сразись с Хроносом.").tagName).toBe("P");
    expect(screen.getByText("Продолжение Hades.").tagName).toBe("P");
    expect(screen.getByText("Supergiant Games")).toBeTruthy();
    // Ни достижений (даже «Private» не показалась бы), ни ссылки на Steam.
    expect(screen.queryByText("Достижения")).toBeNull();
    expect(screen.queryByText("Открыть в Steam ↗")).toBeNull();
    expect(screen.queryByText("Steam не дал описание этой игры")).toBeNull();
  });

  it("notRunnable EGS game: caption instead of «Играть»/«Установить», no button", async () => {
    renderGame(
      AsyncResult.success({
        ...egsView(),
        egs: {
          ...egsView().egs!,
          notRunnable: "Требует EGS-клиент, пока не поддерживается",
        },
      }),
      1_800_000_001,
    );
    await screen.findByRole("heading", { name: "Hades II" });
    expect(
      screen.getAllByText("Требует EGS-клиент, пока не поддерживается").length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: /Играть|Установить/ }),
    ).toBeNull();
  });

  it("EGS hero image failing to load falls back the same way a missing hero does", async () => {
    renderGame(
      AsyncResult.success({
        ...egsView(),
        egs: { ...egsView().egs!, heroUrl: "https://egs.example.com/hero.jpg" },
      }),
      1_800_000_001,
    );
    await screen.findByRole("heading", { name: "Hades II" });
    const header = document.querySelector(
      'header img[src="https://egs.example.com/hero.jpg"]',
    ) as HTMLImageElement;
    expect(header).toBeTruthy();
    fireEvent.error(header);
    expect(
      document.querySelector(
        'header img[src="https://egs.example.com/hero.jpg"]',
      ),
    ).toBeNull();
  });
});

describe("appGameRoute", () => {
  const routeTree = rootRoute.addChildren([
    appRoute.addChildren([appIndexRoute, appGameRoute]),
  ]);

  function renderAt(
    path: string,
    gameResult: AsyncResult.AsyncResult<GameView, { readonly _tag: string }>,
    active: SessionView | null = null,
  ) {
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [path] }),
    });
    const rendered = render(
      <RegistryProvider
        initialValues={[
          [meAtom, AsyncResult.success(user)],
          [
            libraryAtom,
            AsyncResult.success({
              _tag: "Ready",
              entries: [],
              syncedAt: null,
              steamProfile: true,
            } as LibraryView),
          ],
          [recentAtom, AsyncResult.success([])],
          [activeSessionAtom, AsyncResult.success(active)],
          [gameAtom(620), gameResult],
        ]}
      >
        <RouterProvider router={router} />
      </RegistryProvider>,
    );
    return Object.assign(router, { container: rendered.container });
  }

  it("/app/game/abc redirects to /app", async () => {
    const router = renderAt("/app/game/abc", AsyncResult.initial());
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
  });

  it("/app/game/620 renders GamePage for appId 620", async () => {
    renderAt(
      "/app/game/620",
      AsyncResult.success(view({ appId: 620, name: "Portal 2" })),
    );
    expect(
      await screen.findByRole("heading", { name: "Portal 2" }),
    ).toBeTruthy();
  });

  it("страница игры занимает всю ширину: у оболочки нет правой колонки", async () => {
    const { container } = renderAt(
      "/app/game/620",
      AsyncResult.success(view({ appId: 620, name: "Portal 2" })),
    );
    await screen.findByRole("heading", { name: "Portal 2" });
    expect(
      container
        .querySelector(".min-h-dvh")
        ?.classList.contains("md:grid-cols-[84px_minmax(0,1fr)]"),
    ).toBe(true);
  });

  it("shows the action button in the sticky slot on mobile", async () => {
    renderAt(
      "/app/game/620",
      AsyncResult.success(view({ appId: 620, name: "Portal 2" })),
    );
    await screen.findByRole("heading", { name: "Portal 2" });
    // Одна кнопка в шапке (десктоп), вторая — в закреплённом слоте над нижней панелью.
    expect(
      screen.getAllByRole("button", { name: "Играть: Portal 2" }),
    ).toHaveLength(2);
  });

  it("игра уже запущена — «Вернуться» одна, в сцене", async () => {
    renderAt(
      "/app/game/620",
      AsyncResult.success(view({ appId: 620, name: "Portal 2" })),
      { ...playing, appId: 620, gameName: "Portal 2" },
    );
    await screen.findByRole("heading", { name: "Portal 2", level: 1 });
    expect(screen.getAllByRole("button", { name: /^Вернуться/ })).toHaveLength(
      1,
    );
  });

  it("own game without source has no fan-port row", async () => {
    const base = ownView();
    if (base.own === null) throw new Error("own");
    renderGame(
      AsyncResult.success({ ...base, own: { ...base.own, source: null } }),
      1900000001,
    );
    await screen.findByRole("heading", {
      name: "The Legend of Zelda: Ocarina of Time",
    });
    expect(screen.getByText("Приключение Линка в Хайруле.")).toBeTruthy();
    expect(screen.queryByText("Фанатский ПК-порт")).toBeNull();
  });
});
