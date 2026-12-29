import {
  afterEach,
  describe,
  expect,
  it,
  jest,
  mock,
  setSystemTime,
} from "bun:test";
import type {
  InstallStage,
  SessionStage,
  SessionState,
  SessionTiming,
  SessionView,
  StageTiming,
} from "@cg/rpc";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { RouterProvider } from "@tanstack/react-router";
import { LoadingScreen } from "../../../src/features/session/LoadingScreen";
import { Player } from "../../../src/features/session/Player";
import { steamDialogHint } from "../../../src/features/session/steamDialog";
import {
  formatElapsed,
  formatNorm,
  type LoadingGroupKey,
  type LoadingStep,
  loadingGroups,
  loadingProgress,
  revealDue,
  stageNormMs,
  waitSummary,
} from "../../../src/features/session/loadingSteps";
import { testRouter } from "../../router";

const view = (state: SessionState, patch: Partial<SessionView> = {}) =>
  ({
    id: "0b5c1a52-7f4e-4f1e-9a43-3c1d2e5f6a7b",
    appId: 1966900,
    gameName: "20 Minutes Till Dawn",
    state,
    streamReady: false,
    failReason: null,
    idleDeadline: null,
    installPercent: null,
    stage: null,
    installStage: null,
    hadInstall: false,
    timing: null,
    playedSeconds: 0,
    previousPlayedAt: null,
    createdAt: "2026-10-27T10:00:00.000Z",
    queue: null,
    limit: null,
    stopRequested: false,
    installExpected: false,
    streamToken: null,
    steamDialog: null,
    ...patch,
  }) satisfies SessionView;

const noop = () => {};

const renderPlayer = (v: SessionView, onExit: () => void = noop) =>
  render(
    <Player
      view={v}
      onExit={onExit}
      onHere={noop}
      onLibrary={noop}
      onPlayAgain={noop}
    />,
  );

const launch = [
  "Готовим компьютер",
  "Запускаем Steam",
  "Входим в аккаунт",
  "Готовим игру",
  "Загружаем игру",
];

const shape = (
  v: SessionView,
  options?: { readonly waitingPrevious?: boolean },
) =>
  loadingGroups(v, undefined, options).map(({ key, status }) => [key, status]);

/** Подэтапы группы `key`. */
const stepsOf = (
  v: SessionView,
  key: LoadingGroupKey,
  nowServerMs?: number,
  options?: { readonly waitingPrevious?: boolean },
): ReadonlyArray<LoadingStep> =>
  loadingGroups(v, nowServerMs, options).find((g) => g.key === key)?.steps ??
  [];

describe("loading screen", () => {
  it("steps for a launch at prepare", () => {
    expect(shape(view("starting", { stage: "prepare" }))).toEqual([
      ["server", "done"],
      ["launch", "now"],
    ]);
    expect(stepsOf(view("starting", { stage: "prepare" }), "launch")).toEqual([
      { label: "Готовим компьютер", status: "done" },
      { label: "Запускаем Steam", status: "done" },
      { label: "Входим в аккаунт", status: "done" },
      { label: "Готовим игру", status: "now" },
      { label: "Загружаем игру", status: "next" },
    ]);
    // `playing` до появления окна — те же этапы.
    expect(
      stepsOf(view("playing", { stage: "loading" }), "launch").at(-1),
    ).toEqual({ label: "Загружаем игру", status: "now" });
    // Этап ещё не пришёл — первый.
    expect(stepsOf(view("starting"), "launch")[0]).toEqual({
      label: "Готовим компьютер",
      status: "now",
    });
    // Окно игры появилось — все группы сделаны.
    expect(shape(view("playing", { stage: "visible" }))).toEqual([
      ["server", "done"],
      ["launch", "done"],
    ]);
  });

  it("queued without install: Сервер now, Запуск игры next", () => {
    const groups = loadingGroups(view("queued"));
    expect(
      groups.map(({ key, label, status }) => [key, label, status]),
    ).toEqual([
      ["server", "Сервер", "now"],
      ["launch", "Запуск игры", "next"],
    ]);
    expect(stepsOf(view("queued"), "server")).toEqual([
      { label: "Ждём свободный сервер", status: "now" },
    ]);
    expect(stepsOf(view("queued"), "launch")).toEqual(
      launch.map((label) => ({ label, status: "next" as const })),
    );
    renderPlayer(view("queued"));
    expect(screen.getByText("Ждём свободный сервер")).toBeTruthy();
    expect(screen.getByText("20 Minutes Till Dawn")).toBeTruthy();
  });

  it("queued with installExpected shows all three categories from the start", () => {
    const queued = view("queued", { installExpected: true });
    expect(shape(queued)).toEqual([
      ["server", "now"],
      ["install", "next"],
      ["launch", "next"],
    ]);
    expect(loadingGroups(queued).map((g) => g.label)).toEqual([
      "Сервер",
      "Установка игры",
      "Запуск игры",
    ]);
    // Подэтапы есть у всех групп — свёрнутость решает экран.
    expect(stepsOf(queued, "install").map((s) => s.label)).toEqual([
      "Готовим установщик",
      "Входим в Steam",
      "Steam готовит загрузку",
      "Ставим компоненты Steam",
      "Скачиваем игру",
      "Переносим игру в библиотеку",
    ]);
    expect(stepsOf(queued, "install").every((s) => s.status === "next")).toBe(
      true,
    );
  });

  it("installing: Сервер done, Установка игры now with the percent", () => {
    const installing = view("installing", {
      installStage: "downloading",
      installPercent: 42,
      hadInstall: true,
    });
    expect(shape(installing)).toEqual([
      ["server", "done"],
      ["install", "now"],
      ["launch", "next"],
    ]);
    expect(stepsOf(installing, "install")).toEqual([
      { label: "Готовим установщик", status: "done" },
      { label: "Входим в Steam", status: "done" },
      { label: "Steam готовит загрузку", status: "done" },
      { label: "Ставим компоненты Steam", status: "done" },
      { label: "Скачиваем игру · 42 %", status: "now" },
      { label: "Переносим игру в библиотеку", status: "next" },
    ]);
    renderPlayer(installing);
    expect(screen.getByText("Скачиваем игру · 42 %")).toBeTruthy();
    expect(
      screen.getByText("Время установки не входит в игровое"),
    ).toBeTruthy();
  });

  it("after install: Запуск игры starts with Ждём свободный сервер", () => {
    const queued = view("queued", { hadInstall: true });
    expect(shape(queued)).toEqual([
      ["server", "done"],
      ["install", "done"],
      ["launch", "now"],
    ]);
    expect(stepsOf(queued, "launch")).toEqual([
      { label: "Ждём свободный сервер", status: "now" },
      ...launch.map((label) => ({ label, status: "next" as const })),
    ]);
    expect(stepsOf(queued, "install").every((s) => s.status === "done")).toBe(
      true,
    );

    const starting = view("starting", { stage: "steam", hadInstall: true });
    expect(shape(starting)).toEqual([
      ["server", "done"],
      ["install", "done"],
      ["launch", "now"],
    ]);
    expect(stepsOf(starting, "launch")).toEqual([
      { label: "Ждём свободный сервер", status: "done" },
      { label: "Готовим компьютер", status: "done" },
      { label: "Запускаем Steam", status: "now" },
      { label: "Входим в аккаунт", status: "next" },
      { label: "Готовим игру", status: "next" },
      { label: "Загружаем игру", status: "next" },
    ]);
  });

  it("waitingPrevious puts Завершаем прошлую сессию… first in Сервер", () => {
    const waiting = { waitingPrevious: true };
    expect(stepsOf(view("queued"), "server", undefined, waiting)).toEqual([
      { label: "Завершаем прошлую сессию…", status: "now" },
      { label: "Ждём свободный сервер", status: "next" },
    ]);
    expect(shape(view("queued"), waiting)).toEqual([
      ["server", "now"],
      ["launch", "next"],
    ]);
    // Экран: проп необязательный, работает с синтетическим `queued` без очереди.
    render(
      <LoadingScreen
        view={view("queued")}
        msInStage={0}
        nowServerMs={Date.now()}
        onCancel={noop}
        onReveal={undefined}
        waitingPrevious
      />,
    );
    expect(screen.getByText("Завершаем прошлую сессию…")).toBeTruthy();
  });

  it("install the server did not predict still appears before Запуск игры", () => {
    const installing = view("installing", {
      installStage: "login",
      installExpected: false,
    });
    expect(shape(installing)).toEqual([
      ["server", "done"],
      ["install", "now"],
      ["launch", "next"],
    ]);
  });

  it("only the current category is expanded and marked сейчас", () => {
    renderPlayer(
      view("installing", {
        installStage: "downloading",
        installPercent: 42,
        hadInstall: true,
      }),
    );
    for (const label of ["Сервер", "Установка игры", "Запуск игры"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    // Текущая группа раскрыта, с меткой «сейчас».
    expect(screen.getByText("Скачиваем игру · 42 %")).toBeTruthy();
    expect(screen.getByText("Готовим установщик")).toBeTruthy();
    expect(screen.getAllByText("сейчас")).toHaveLength(1);
    expect(
      screen
        .getByText("Скачиваем игру · 42 %")
        .closest("li")
        ?.getAttribute("aria-current"),
    ).toBe("step");
    // `next` («Запуск игры») и `done` («Сервер») свёрнуты.
    expect(screen.queryByText("Запускаем Steam")).toBeNull();
    expect(screen.queryByText("Ждём свободный сервер")).toBeNull();
  });

  it("progress never reaches the next stage before it starts", () => {
    const forever = 10 ** 9;
    const launchStages: ReadonlyArray<SessionStage> = [
      "computer",
      "steam",
      "login",
      "prepare",
      "loading",
    ];
    for (const hadInstall of [false, true]) {
      for (const [i, stage] of launchStages.entries()) {
        const late = loadingProgress(
          view("starting", { stage, hadInstall }),
          forever,
        );
        const next = launchStages[i + 1];
        const bound =
          next === undefined
            ? 1
            : loadingProgress(view("playing", { stage: next, hadInstall }), 0);
        expect(late).toBeLessThan(bound);
        expect(late).toBeGreaterThan(
          loadingProgress(view("starting", { stage, hadInstall }), 0),
        );
      }
    }

    const installStages: ReadonlyArray<InstallStage> = [
      "preparing",
      "login",
      "library",
      "components",
      "downloading",
      "moving",
    ];
    for (const [i, installStage] of installStages.entries()) {
      const late = loadingProgress(
        view("installing", { installStage, installPercent: 100 }),
        forever,
      );
      const next = installStages[i + 1];
      const bound =
        next === undefined
          ? 1
          : loadingProgress(
              view("installing", { installStage: next, installPercent: 0 }),
              0,
            );
      expect(late).toBeLessThan(bound);
    }

    // Скачивание — по проценту, а не по времени.
    const at = (installPercent: number) =>
      loadingProgress(
        view("installing", { installStage: "downloading", installPercent }),
        0,
      );
    expect(at(42)).toBeGreaterThan(at(10));
    expect(at(10)).toBeGreaterThan(at(0));
    // Компоненты Steam — тоже по проценту (их байты).
    const components = (installPercent: number) =>
      loadingProgress(
        view("installing", { installStage: "components", installPercent }),
        0,
      );
    expect(components(60)).toBeGreaterThan(components(10));
  });

  it("components: Steam installs its runtimes with their own percent", () => {
    const components = view("installing", {
      installStage: "components",
      installPercent: 30,
    });
    expect(stepsOf(components, "install")).toEqual([
      { label: "Готовим установщик", status: "done" },
      { label: "Входим в Steam", status: "done" },
      { label: "Steam готовит загрузку", status: "done" },
      { label: "Ставим компоненты Steam · 30 %", status: "now" },
      { label: "Скачиваем игру", status: "next" },
      { label: "Переносим игру в библиотеку", status: "next" },
    ]);
  });

  it("library: Steam prepares the download, the bar creeps without a percent", () => {
    const library = view("installing", {
      installStage: "library",
      installPercent: 0,
    });
    expect(stepsOf(library, "install")).toEqual([
      { label: "Готовим установщик", status: "done" },
      { label: "Входим в Steam", status: "done" },
      { label: "Steam готовит загрузку", status: "now" },
      { label: "Ставим компоненты Steam", status: "next" },
      { label: "Скачиваем игру", status: "next" },
      { label: "Переносим игру в библиотеку", status: "next" },
    ]);
    // Внутри этапа — по времени: через 30 с заметно дальше начала.
    expect(loadingProgress(library, 30_000)).toBeGreaterThan(
      loadingProgress(library, 0) + 0.02,
    );
  });

  it("one bar across install and launch: it does not slide back after install", () => {
    const forever = 10 ** 9;
    const moving = loadingProgress(
      view("installing", { installStage: "moving", hadInstall: true }),
      forever,
    );
    const launched = loadingProgress(
      view("starting", { stage: "computer", hadInstall: true }),
      0,
    );
    expect(moving).toBeLessThanOrEqual(launched);
    // Весь путь по порядку — полоска не убывает ни на одном переходе.
    const path: ReadonlyArray<SessionView> = [
      view("queued"),
      view("installing", { hadInstall: true }),
      view("installing", { installStage: "login", hadInstall: true }),
      view("installing", { installStage: "library", hadInstall: true }),
      view("installing", {
        installStage: "downloading",
        installPercent: 100,
        hadInstall: true,
      }),
      view("installing", { installStage: "moving", hadInstall: true }),
      // После установки сессия ненадолго снова в очереди, пока её не назначат.
      view("queued", { hadInstall: true }),
      view("starting", { stage: "computer", hadInstall: true }),
      view("starting", { stage: "login", hadInstall: true }),
      view("playing", { stage: "loading", hadInstall: true }),
    ];
    for (const [i, v] of path.entries()) {
      const next = path[i + 1];
      if (next === undefined) break;
      expect(loadingProgress(v, forever)).toBeLessThanOrEqual(
        loadingProgress(next, 0),
      );
    }
    // Границы групп: «Сервер» до 0,1, «Установка игры» до 0,55, дальше «Запуск игры».
    expect(loadingProgress(view("queued", { installExpected: true }), 0)).toBe(
      0,
    );
    expect(
      loadingProgress(view("installing", { hadInstall: true }), 0),
    ).toBeCloseTo(0.1);
    expect(
      loadingProgress(view("queued", { hadInstall: true }), 0),
    ).toBeCloseTo(0.55);
    expect(loadingProgress(view("playing", { stage: "visible" }), 0)).toBe(1);
  });

  it("bar does not slide back when installExpected was false and install started", () => {
    const forever = 10 ** 9;
    const path: ReadonlyArray<SessionView> = [
      view("queued", { installExpected: false }),
      view("installing", { installStage: "preparing", hadInstall: true }),
      view("installing", { installStage: "moving", hadInstall: true }),
      view("queued", { hadInstall: true }),
      view("starting", { stage: "computer", hadInstall: true }),
    ];
    for (const [i, v] of path.entries()) {
      const next = path[i + 1];
      if (next === undefined) break;
      expect(loadingProgress(v, forever)).toBeLessThanOrEqual(
        loadingProgress(next, 0),
      );
    }
    // Без установки запуск начинается сразу после «Сервера».
    expect(loadingProgress(view("starting", { stage: "computer" }), 0)).toBe(
      0.1,
    );
  });

  it("cancel asks for confirmation before calling onExit", async () => {
    for (const [v, title] of [
      [view("queued"), "Отменить запуск игры?"],
      [view("installing", { installStage: "login" }), "Отменить установку?"],
      [
        view("starting", { stage: "login", streamReady: true }),
        "Отменить запуск игры?",
      ],
      [
        view("playing", { stage: "loading", streamReady: true }),
        "Отменить запуск игры?",
      ],
    ] as const) {
      const onExit = mock(() => {});
      const r = renderPlayer(v, onExit);
      fireEvent.click(screen.getByRole("button", { name: "Отменить" }));
      expect(await screen.findByText(title)).toBeTruthy();
      expect(onExit).not.toHaveBeenCalled();
      // «Ждать дальше» — экран загрузки остаётся, сессия идёт.
      fireEvent.click(screen.getByRole("button", { name: "Ждать дальше" }));
      expect(onExit).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Отменить" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Да, отменить" }),
      );
      expect(onExit).toHaveBeenCalledTimes(1);
      r.unmount();
    }
  });

  it("cover falls back to the brand background when the image fails", () => {
    const { container } = renderPlayer(view("starting", { stage: "steam" }));
    const cover = () =>
      container.querySelector(
        'img[src="https://cdn.cloudflare.steamstatic.com/steam/apps/1966900/library_600x900.jpg"]',
      );
    const backdrop = () =>
      container.querySelector(
        'img[src="https://cdn.cloudflare.steamstatic.com/steam/apps/1966900/library_hero.jpg"]',
      );
    expect(cover()).not.toBeNull();
    expect(backdrop()).not.toBeNull();

    fireEvent.error(cover() as Element);
    fireEvent.error(backdrop() as Element);
    const retry = (kind: string) =>
      container.querySelector(`img[src="/steam-art/1966900/${kind}.jpg"]`);
    fireEvent.error(retry("cover") as Element);
    fireEvent.error(retry("hero") as Element);
    // Битых картинок нет — остаётся тёмный фон бренда, название и этапы на месте.
    expect(cover()).toBeNull();
    expect(backdrop()).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("20 Minutes Till Dawn")).toBeTruthy();
    expect(screen.getByText("Запускаем Steam")).toBeTruthy();
  });

  it("queued with a queue snapshot shows the queue line instead of the generic wait text", () => {
    renderPlayer(
      view("queued", {
        queue: {
          position: 3,
          total: 7,
          etaMinutes: 10,
          cloudStartingSince: null,
          cloudStage: null,
        },
      }),
    );
    expect(screen.getByText("Вы 3-й в очереди · ≈ 10 мин")).toBeTruthy();
    expect(screen.queryByText("Ждём свободный сервер")).toBeNull();
  });

  it("shared library stages show moving row with correct label and no bar jump", () => {
    const space = view("installing", {
      installStage: "space",
      installPercent: null,
    });
    expect(stepsOf(space, "install")).toEqual([
      { label: "Готовим установщик", status: "done" },
      { label: "Входим в Steam", status: "done" },
      { label: "Steam готовит загрузку", status: "done" },
      { label: "Ставим компоненты Steam", status: "done" },
      { label: "Скачиваем игру", status: "done" },
      { label: "Готовим место для игры", status: "now" },
    ]);

    const publishing = view("installing", {
      installStage: "publishing",
      installPercent: null,
    });
    expect(stepsOf(publishing, "install")).toEqual([
      { label: "Готовим установщик", status: "done" },
      { label: "Входим в Steam", status: "done" },
      { label: "Steam готовит загрузку", status: "done" },
      { label: "Ставим компоненты Steam", status: "done" },
      { label: "Скачиваем игру", status: "done" },
      { label: "Сохраняем игру в библиотеку", status: "now" },
    ]);

    const movingLate = loadingProgress(
      view("installing", { installStage: "moving" }),
      14_000,
    );
    const spaceFresh = loadingProgress(space, 0);
    expect(spaceFresh).toBeGreaterThanOrEqual(movingLate - 0.01);

    const publishingFresh = loadingProgress(publishing, 0);
    expect(publishingFresh).toBeGreaterThanOrEqual(spaceFresh - 0.01);
  });

  it("shared library stage shows the current stage's timer and norm", () => {
    const installTiming = timing({
      install: [
        mark("preparing", -60_000, -55_000),
        mark("login", -55_000, -10_000),
        mark("library", -10_000, 5_000),
        mark("components", 5_000, 20_000),
        mark("downloading", 20_000, 80_000),
        mark("moving", 80_000, null),
      ],
    });
    const moving = view("installing", {
      installStage: "moving",
      timing: installTiming,
    });
    const space = view("installing", {
      installStage: "space",
      timing: {
        ...installTiming,
        install: [...installTiming.install, mark("space", 95_000, null)],
      },
    });

    const movingSteps = stepsOf(moving, "install");
    const spaceSteps = stepsOf(space, "install");
    const movingRow = movingSteps[5]!;
    const spaceRow = spaceSteps[5]!;

    expect(movingRow.label).toMatch(/Переносим/);
    expect(spaceRow.label).toMatch(/место/);
  });
});

describe("loading screen: queue upsell", () => {
  it("loading screen shows queue line and upsell when a higher tariff exists", async () => {
    const queued = view("queued", {
      queue: {
        position: 1,
        total: 2,
        etaMinutes: null,
        cloudStartingSince: null,
        cloudStage: null,
      },
    });
    render(
      <RouterProvider
        router={testRouter(
          <Player
            view={queued}
            onExit={noop}
            onHere={noop}
            onLibrary={noop}
            onPlayAgain={noop}
            higherTariffExists
          />,
        )}
      />,
    );

    expect(
      await screen.findByText("Вы следующий · оцениваем… · за вами ещё 1"),
    ).toBeTruthy();
    const link = screen.getByRole("link", {
      name: "В тарифе выше очередь короче",
    });
    expect(link.getAttribute("href")).toBe("/app/plans");
  });

  it("no upsell hint without a higher tariff", () => {
    renderPlayer(
      view("queued", {
        queue: {
          position: 1,
          total: 1,
          etaMinutes: 5,
          cloudStartingSince: null,
          cloudStage: null,
        },
      }),
    );
    expect(screen.queryByText("В тарифе выше очередь короче")).toBeNull();
  });
});

describe("loading screen: notify when the queue clears", () => {
  const stubNotification = (
    permission: NotificationPermission,
  ): { requestPermission: ReturnType<typeof mock> } => {
    const requestPermission = mock(
      async (): Promise<NotificationPermission> => "granted",
    );
    class FakeNotification {
      static permission: NotificationPermission = permission;
      static requestPermission = requestPermission;
      constructor(public title: string) {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;
    return { requestPermission };
  };

  afterEach(() => {
    delete (globalThis as { Notification?: unknown }).Notification;
  });

  const notifyButton = () =>
    screen.queryByRole("button", {
      name: "Сообщить, когда подойдёт очередь",
    });

  it("shows the button while permission is default, hides it after requesting", async () => {
    const { requestPermission } = stubNotification("default");
    renderPlayer(view("queued"));
    const button = notifyButton();
    expect(button).toBeTruthy();

    fireEvent.click(button as Element);
    expect(requestPermission).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(notifyButton()).toBeNull());
  });

  it("no button once permission is already granted or denied", () => {
    stubNotification("granted");
    renderPlayer(view("queued"));
    expect(notifyButton()).toBeNull();
  });

  it("no button without Notification support, and only while queued", () => {
    renderPlayer(view("queued"));
    expect(notifyButton()).toBeNull();

    stubNotification("default");
    renderPlayer(view("starting"));
    expect(notifyButton()).toBeNull();
  });
});

/** «Сейчас» сервера в тестах времени. */
const T = Date.parse("2026-10-29T10:00:00.000Z");
/** ISO момента `ms` от `T` (обычно в прошлом: `at(-12_300)`). */
const at = (ms: number) => new Date(T + ms).toISOString();

const mark = (
  stage: string,
  from: number,
  to: number | null,
  normMs: number | null = null,
): StageTiming => ({
  stage,
  startedAt: at(from),
  endedAt: to === null ? null : at(to),
  normMs,
});

const timing = (patch: Partial<SessionTiming> = {}): SessionTiming => ({
  serverNow: at(0),
  launch: [],
  install: [],
  launchNormMs: null,
  ...patch,
});

/** Запуск на «Запускаем Steam»: компьютер готовили 8 с, Steam идёт `steamMs`. */
const atSteam = (steamMs: number, patch: Partial<SessionView> = {}) =>
  view("starting", {
    stage: "steam",
    timing: timing({
      launch: [
        mark("computer", -steamMs - 8_000, -steamMs),
        mark("steam", -steamMs, null),
      ],
    }),
    ...patch,
  });

const reveal = () => screen.queryByRole("button", { name: "Показать экран" });
const slowHint = "Дольше обычного — загляните на экран";
const qrHint =
  "Если появилось окно входа Steam — отсканируйте QR-код в мобильном приложении Steam";

/** Рендер на поддельных часах: браузер считает «сейчас» = `T + skewMs`. */
const withClock = (skewMs: number, run: () => void) => {
  jest.useFakeTimers();
  setSystemTime(new Date(T + skewMs));
  try {
    run();
  } finally {
    jest.useRealTimers();
    setSystemTime();
  }
};

describe("loading screen timers", () => {
  it("formats norms rounded to 5 s and elapsed as m:ss", () => {
    expect(formatNorm(29_999)).toBe("~30 с");
    expect(formatNorm(12_400)).toBe("~10 с");
    expect(formatNorm(100_000)).toBe("~1:40");
    expect(formatNorm(57_600)).toBe("~1:00");
    // Не «~0 с»: норма хотя бы 5 с.
    expect(formatNorm(0)).toBe("~5 с");
    expect(formatElapsed(12_300)).toBe("0:12");
    expect(formatElapsed(65_000)).toBe("1:05");
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(-3_000)).toBe("0:00");
  });

  it("stage norm: the server's, else the built-in estimate", () => {
    const t = timing({
      launch: [
        mark("computer", -20_000, -5_000, 12_000),
        mark("steam", -5_000, null),
      ],
      install: [mark("login", -50_000, null, 40_000)],
    });
    expect(stageNormMs(t, "launch", "computer")).toBe(12_000);
    // Нормы с сервера нет — ориентировочная `STAGE_MS`.
    expect(stageNormMs(t, "launch", "steam")).toBe(30_000);
    expect(stageNormMs(t, "launch", "login")).toBe(15_000);
    // `login` есть и у запуска, и у установки — нормы у них свои.
    expect(stageNormMs(t, "install", "login")).toBe(40_000);
    expect(stageNormMs(timing(), "install", "login")).toBe(45_000);
    expect(stageNormMs(timing(), "install", "publishing")).toBe(120_000);
    // У скачивания нормы нет — там процент.
    expect(stageNormMs(t, "install", "downloading")).toBeNull();
    expect(stageNormMs(t, "install", "components")).toBeNull();
  });

  it("steps show done durations and the current stage's norm and elapsed", () => {
    expect(stepsOf(atSteam(12_300), "launch", T)).toEqual([
      { label: "Готовим компьютер · 0:08", status: "done" },
      { label: "Запускаем Steam · обычно ~30 с · 0:12", status: "now" },
      { label: "Входим в аккаунт", status: "next" },
      { label: "Готовим игру", status: "next" },
      { label: "Загружаем игру", status: "next" },
    ]);
    // Норма с сервера.
    const prepare = view("playing", {
      stage: "prepare",
      timing: timing({ launch: [mark("prepare", -5_000, null, 98_000)] }),
    });
    expect(stepsOf(prepare, "launch", T)[3]).toEqual({
      label: "Готовим игру · обычно ~1:40 · 0:05",
      status: "now",
    });
    // Пропущенный агентом этап — без времени.
    expect(stepsOf(prepare, "launch", T)[0]).toEqual({
      label: "Готовим компьютер",
      status: "done",
    });
  });

  it("bar inside a marked stage follows the server time, not the client's msInStage", () => {
    const steam = atSteam(12_300);
    // Клиент видит этап 0 мс (перезагрузил страницу) или минуту — полоска та же:
    // от `startedAt` отметки до «сейчас» сервера.
    expect(loadingProgress(steam, 0, T)).toBe(
      loadingProgress(steam, 60_000, T),
    );
    expect(loadingProgress(steam, 0, T)).toBeGreaterThan(
      loadingProgress(steam, 0),
    );
    // Этап идёт дольше — полоска дальше, при том же `msInStage`.
    expect(loadingProgress(atSteam(25_000), 0, T)).toBeGreaterThan(
      loadingProgress(steam, 0, T),
    );
    // Норма этапа с сервера: при норме вдвое больше — доля меньше.
    const slowNorm = view("starting", {
      stage: "steam",
      timing: timing({ launch: [mark("steam", -12_300, null, 60_000)] }),
    });
    expect(loadingProgress(slowNorm, 0, T)).toBeLessThan(
      loadingProgress(steam, 0, T),
    );
    // Установка — тоже по отметке, по норме установки.
    const library = view("installing", {
      installStage: "library",
      timing: timing({ install: [mark("library", -30_000, null)] }),
    });
    expect(loadingProgress(library, 0, T)).toBe(
      loadingProgress(library, 30_000),
    );
  });

  it("bar without the stage's mark creeps by msInStage as before", () => {
    const unmarked = view("starting", {
      stage: "steam",
      timing: timing({ launch: [mark("computer", -20_000, -10_000)] }),
    });
    expect(loadingProgress(unmarked, 12_300, T)).toBe(
      loadingProgress(unmarked, 12_300),
    );
    expect(loadingProgress(unmarked, 30_000, T)).toBeGreaterThan(
      loadingProgress(unmarked, 0, T),
    );
    // Без `timing` вовсе — так же.
    const old = view("starting", { stage: "steam" });
    expect(loadingProgress(old, 12_300, T)).toBe(loadingProgress(old, 12_300));
    // Скачивание — по проценту, отметка его не меняет.
    const downloading = view("installing", {
      installStage: "downloading",
      installPercent: 40,
      timing: timing({ install: [mark("downloading", -90_000, null)] }),
    });
    expect(loadingProgress(downloading, 0, T)).toBe(
      loadingProgress(downloading, 0),
    );
  });

  it("header: time to play and time waited", () =>
    withClock(0, () => {
      const launchView = view("starting", {
        stage: "login",
        createdAt: at(-70_000),
        timing: timing({
          launch: [
            mark("computer", -65_000, -57_000),
            mark("steam", -57_000, -3_000),
            mark("login", -3_000, null),
          ],
        }),
      });
      // Нормы всего запуска с сервера нет — сумма норм этапов (10+30+15+30+15 с): осталось 35 с.
      const r = renderPlayer(launchView);
      expect(screen.getByText("До игры ≈ 1 мин")).toBeTruthy();
      expect(screen.getByText("вы ждёте 1:10")).toBeTruthy();
      expect(screen.getByText("Готовим компьютер · 0:08")).toBeTruthy();
      expect(screen.getByText("Запускаем Steam · 0:54")).toBeTruthy();
      expect(
        screen.getByText("Входим в аккаунт · обычно ~15 с · 0:03"),
      ).toBeTruthy();
      r.unmount();

      const withNorm = renderPlayer(
        view("starting", {
          stage: "computer",
          timing: timing({
            launch: [mark("computer", -4_000, null)],
            launchNormMs: 93_000,
          }),
        }),
      );
      // 93 − 4 = 89 с.
      expect(screen.getByText("До игры ≈ 2 мин")).toBeTruthy();
      withNorm.unmount();

      const installing = view("installing", {
        installStage: "downloading",
        installPercent: 42,
        hadInstall: true,
        timing: timing({
          install: [
            mark("preparing", -130_000, -120_000),
            mark("login", -120_000, -100_000),
            mark("library", -100_000, -72_000),
            mark("downloading", -72_000, null),
          ],
        }),
      });
      renderPlayer(installing);
      // 42 % за 72 с: ещё ~99 с скачивания + перенос 15 с + запуск 100 с.
      expect(screen.getByText("До игры ≈ 4 мин")).toBeTruthy();
      expect(screen.getByText("Скачиваем игру · 42 % · 1:12")).toBeTruthy();
      expect(screen.getByText("Готовим установщик · 0:10")).toBeTruthy();
      expect(screen.queryByText(/обычно/)).toBeNull();
    }));

  it("show screen appears only past twice the stage norm, with a hint", () =>
    withClock(0, () => {
      // «Запускаем Steam» (норма 30 с) идёт 57 с — 1,9×: кнопки нет.
      const { rerender } = renderPlayer(atSteam(57_000, { streamReady: true }));
      expect(reveal()).toBeNull();
      expect(screen.queryByText(slowHint)).toBeNull();
      // Ещё 6 с — 2,1×: кнопка и подсказка.
      act(() => jest.advanceTimersByTime(6_000));
      expect(reveal()).toBeTruthy();
      expect(screen.getByText(slowHint)).toBeTruthy();
      expect(
        screen.getByText("Запускаем Steam · обычно ~30 с · 1:03"),
      ).toBeTruthy();

      // Этап сменился, норма нового ещё не превышена — кнопка остаётся, подсказки нет.
      rerender(
        <Player
          view={view("playing", {
            stage: "prepare",
            streamReady: true,
            timing: timing({
              serverNow: at(6_000),
              launch: [
                mark("steam", -63_000, 6_000),
                mark("prepare", 6_000, null),
              ],
            }),
          })}
          onExit={noop}
          onHere={noop}
          onLibrary={noop}
          onPlayAgain={noop}
        />,
      );
      expect(
        screen.getByText("Готовим игру · обычно ~30 с · 0:00"),
      ).toBeTruthy();
      expect(reveal()).toBeTruthy();
      expect(screen.queryByText(slowHint)).toBeNull();
    }));

  it("no show screen without a stream, even past twice the norm", () =>
    withClock(0, () => {
      renderPlayer(atSteam(90_000));
      expect(reveal()).toBeNull();
      expect(revealDue(atSteam(90_000), T)).toBe(false);
      expect(revealDue(atSteam(90_000, { streamReady: true }), T)).toBe(true);
      expect(revealDue(atSteam(57_000, { streamReady: true }), T)).toBe(false);
    }));

  it("login shows the button and the QR hint right away", () =>
    withClock(0, () => {
      renderPlayer(
        view("starting", {
          stage: "login",
          streamReady: true,
          timing: timing({ launch: [mark("login", -1_000, null)] }),
        }),
      );
      expect(reveal()).toBeTruthy();
      expect(screen.getByText(qrHint)).toBeTruthy();
      expect(screen.queryByText(slowHint)).toBeNull();
    }));

  it("the browser clock does not change the times (serverNow)", () =>
    withClock(120_000, () => {
      renderPlayer(atSteam(12_300, { streamReady: true }));
      expect(
        screen.getByText("Запускаем Steam · обычно ~30 с · 0:12"),
      ).toBeTruthy();
      expect(screen.getByText("До игры ≈ 2 мин")).toBeTruthy();
      // Часы браузера на 2 минуты впереди — но 2× по серверу не превышено.
      expect(reveal()).toBeNull();
      act(() => jest.advanceTimersByTime(2_000));
      expect(
        screen.getByText("Запускаем Steam · обычно ~30 с · 0:14"),
      ).toBeTruthy();
    }));

  it("without timing the screen looks as before: no times, button with a stream", () =>
    withClock(0, () => {
      renderPlayer(view("starting", { stage: "steam", streamReady: true }));
      expect(screen.getByText("Запускаем Steam")).toBeTruthy();
      expect(screen.queryByText(/До игры/)).toBeNull();
      expect(screen.queryByText(/обычно/)).toBeNull();
      expect(reveal()).toBeTruthy();
    }));

  it("queued has no timers", () =>
    withClock(0, () => {
      renderPlayer(
        view("queued", {
          timing: timing({ launch: [] }),
        }),
      );
      expect(screen.getByText("Ждём свободный сервер")).toBeTruthy();
      expect(screen.getByText("До игры: считаем…")).toBeTruthy();
      expect(screen.queryByText(/идёт/)).toBeNull();
      expect(screen.queryByText(/обычно/)).toBeNull();
    }));
});

describe("loading screen: category durations", () => {
  it("«Сервер» без установки: время от создания сессии до начала запуска, и не пропадает дальше", () => {
    const starting = view("starting", {
      stage: "steam",
      createdAt: at(-20_000),
      timing: timing({
        launch: [
          mark("computer", -12_000, -4_000),
          mark("steam", -4_000, null),
        ],
      }),
    });
    const server = loadingGroups(starting, T)[0]!;
    expect(server.status).toBe("done");
    expect(server.duration).toBe("0:08");
    // Запуск продолжается дальше — отметка «Готовим компьютер» остаётся в `timing.launch`
    // (апи фильтрует только `visible`), время «Сервера» не пропадает.
    const later = view("playing", {
      stage: "prepare",
      createdAt: at(-20_000),
      timing: timing({
        launch: [
          mark("computer", -12_000, -4_000),
          mark("steam", -4_000, 1_000),
          mark("prepare", 1_000, null),
        ],
      }),
    });
    expect(loadingGroups(later, T)[0]!.duration).toBe("0:08");
  });

  it("«Сервер» без timing — время неизвестно, не выдумываем", () => {
    const starting = view("starting", { stage: "steam" });
    expect(loadingGroups(starting, T)[0]!.duration).toBeNull();
  });

  it("«Сервер» с установкой: время до начала установки, пока отметка жива", () => {
    const installing = view("installing", {
      installStage: "downloading",
      installPercent: 50,
      hadInstall: true,
      createdAt: at(-30_000),
      timing: timing({
        install: [
          mark("preparing", -20_000, -15_000),
          mark("downloading", -15_000, null),
        ],
      }),
    });
    const server = loadingGroups(installing, T)[0]!;
    expect(server.status).toBe("done");
    expect(server.duration).toBe("0:10");
  });

  it("«Сервер» после установки: апи уже стёр отметку её начала — время скрывается, а не выдумывается", () => {
    // `SessionRepo.timingOf` отдаёт отметки установки только пока `state === "installing"`
    // (`installJobId` после установки остаётся «для истории», а отметки — нет).
    const queued = view("queued", {
      hadInstall: true,
      createdAt: at(-30_000),
      timing: timing({ install: [], launch: [] }),
    });
    const server = loadingGroups(queued, T)[0]!;
    expect(server.status).toBe("done");
    expect(server.duration).toBeNull();
  });

  it("«Установка игры» своего времени не показывает — апи стирает её отметки вместе с выходом из installing", () => {
    const queued = view("queued", {
      hadInstall: true,
      timing: timing({ install: [], launch: [] }),
    });
    const install = loadingGroups(queued, T).find((g) => g.key === "install");
    expect(install?.status).toBe("done");
    expect(install?.duration).toBeNull();
  });

  it("рендерит время «Сервера» рядом с галочкой", () =>
    withClock(0, () => {
      renderPlayer(
        view("starting", {
          stage: "steam",
          createdAt: at(-20_000),
          timing: timing({
            launch: [
              mark("computer", -12_000, -4_000),
              mark("steam", -4_000, null),
            ],
          }),
        }),
      );
      expect(screen.getByText("Сервер").closest("div")?.textContent).toContain(
        "0:08",
      );
    }));
});

describe("steam dialog on the loading screen", () => {
  it("offers the screen immediately with a dialog and a ready stream, never without a stream", () => {
    const dialog = { title: "Error - Steam", since: at(-5_000) };
    // Этап только начался (5 с << норма 30 с) — без окна кнопки бы не было.
    expect(
      revealDue(atSteam(5_000, { steamDialog: dialog, streamReady: true }), T),
    ).toBe(true);
    expect(
      revealDue(atSteam(5_000, { steamDialog: dialog, streamReady: false }), T),
    ).toBe(false);
  });

  it("shows the title and the hint for the dialog, and highlights the reveal button", () =>
    withClock(0, () => {
      renderPlayer(
        atSteam(5_000, {
          streamReady: true,
          steamDialog: { title: "Error - Steam", since: at(-5_000) },
        }),
      );
      expect(screen.getByText("Steam ждёт вашего ответа")).toBeTruthy();
      expect(
        screen.getByText(
          "Если Steam пишет, что аккаунт уже играет на другом компьютере, нажмите «Continue» — та игра закроется. Иначе прочитайте окно и ответьте на него.",
        ),
      ).toBeTruthy();
      const button = reveal();
      expect(button).toBeTruthy();
      expect(button?.className).toContain("bg-brand-gradient");
      // Окно есть — обычные подсказки про QR/задержку не показываются.
      expect(screen.queryByText(qrHint)).toBeNull();
    }));

  it("on login the QR hint keeps showing even with a dialog open", () =>
    withClock(0, () => {
      // Окно Steam на «Входим в аккаунт» часто и есть окно входа — подсказка
      // про QR не должна пропадать из-за него.
      renderPlayer(
        view("starting", {
          stage: "login",
          streamReady: true,
          steamDialog: { title: "Error - Steam", since: at(-5_000) },
        }),
      );
      expect(screen.getByText("Steam ждёт вашего ответа")).toBeTruthy();
      expect(screen.getByText(steamDialogHint("Error - Steam"))).toBeTruthy();
      expect(screen.getByText(qrHint)).toBeTruthy();
    }));

  it("without a dialog the screen is unchanged: no title, no hint, no highlight", () =>
    withClock(0, () => {
      renderPlayer(atSteam(57_000, { streamReady: true }));
      expect(screen.queryByText("Steam ждёт вашего ответа")).toBeNull();
      act(() => jest.advanceTimersByTime(6_000));
      const button = reveal();
      expect(button).toBeTruthy();
      expect(button?.className).not.toContain("bg-brand-gradient");
    }));
});

describe("own game loading screen", () => {
  const own = (state: SessionState, patch: Partial<SessionView> = {}) =>
    view(state, {
      appId: 1900000001,
      gameName: "The Legend of Zelda: Ocarina of Time",
      ...patch,
    });

  it("own game loading screen has two steps and no Steam QR hint", () => {
    expect(stepsOf(own("starting", { stage: "computer" }), "launch")).toEqual([
      { label: "Готовим компьютер", status: "now" },
      { label: "Запускаем игру", status: "next" },
    ]);
    expect(stepsOf(own("playing", { stage: "loading" }), "launch")).toEqual([
      { label: "Готовим компьютер", status: "done" },
      { label: "Запускаем игру", status: "now" },
    ]);
    expect(shape(own("queued"))).toEqual([
      ["server", "now"],
      ["launch", "next"],
    ]);
    expect(stepsOf(own("queued"), "launch")).toEqual([
      { label: "Готовим компьютер", status: "next" },
      { label: "Запускаем игру", status: "next" },
    ]);
    // Полоска: «Запускаем игру» — вторая половина отрезка запуска [0,1; 1].
    expect(
      loadingProgress(own("playing", { stage: "loading" }), 0),
    ).toBeCloseTo(0.55);

    // Без `timing` у Steam-игры в `starting` подсказка про QR есть всегда — у своей нет.
    renderPlayer(own("starting", { stage: "computer", streamReady: true }));
    expect(screen.getByText("Готовим компьютер")).toBeTruthy();
    expect(screen.getByText("Запускаем игру")).toBeTruthy();
    expect(screen.queryByText(/Steam/)).toBeNull();
    expect(screen.queryByText(qrHint)).toBeNull();
    expect(reveal()).toBeTruthy();
  });

  it("own game: header total sums only its two stage norms", () =>
    withClock(0, () => {
      renderPlayer(
        own("starting", {
          stage: "loading",
          timing: timing({
            launch: [
              mark("computer", -12_000, -4_000),
              mark("loading", -4_000, null),
            ],
          }),
        }),
      );
      // 10 + 15 с, а не сумма всех этапов Steam-запуска: осталось 13 с.
      expect(screen.getByText("До игры ≈ 1 мин")).toBeTruthy();
      expect(
        screen.getByText("Запускаем игру · обычно ~15 с · 0:04"),
      ).toBeTruthy();
    }));
});

describe("wait summary", () => {
  const queue = (patch: Partial<NonNullable<SessionView["queue"]>> = {}) => ({
    position: 1,
    total: 1,
    etaMinutes: 5,
    cloudStartingSince: null,
    cloudStage: null,
    ...patch,
  });
  const queued = (patch: Partial<SessionView> = {}) =>
    view("queued", {
      createdAt: at(-80_000),
      timing: timing(),
      queue: queue(),
      ...patch,
    });
  const left = (v: SessionView) => waitSummary(v, T)?.left;

  it("queue eta plus the launch norm, and the time waited", () => {
    // 5 мин + 100 с.
    expect(waitSummary(queued(), T)).toEqual({
      left: "До игры ≈ 7 мин",
      waited: "вы ждёте 1:20",
    });
    // После установки — снова очередь, установки в оценке уже нет.
    expect(left(queued({ hadInstall: true, installExpected: true }))).toBe(
      "До игры ≈ 7 мин",
    );
  });

  it("cloud server boot counts down from 2 min and never goes negative", () => {
    expect(
      left(queued({ queue: queue({ cloudStartingSince: at(-30_000) }) })),
    ).toBe("До игры ≈ 4 мин");
    expect(
      left(queued({ queue: queue({ cloudStartingSince: at(-180_000) }) })),
    ).toBe("До игры ≈ 2 мин");
  });

  it("unknown queue or install is «считаем…», over an hour wins", () => {
    expect(left(queued({ queue: null }))).toBe("До игры: считаем…");
    expect(left(queued({ queue: queue({ etaMinutes: null }) }))).toBe(
      "До игры: считаем…",
    );
    expect(left(queued({ installExpected: true }))).toBe("До игры: считаем…");
    expect(
      left(queued({ installExpected: true, queue: queue({ etaMinutes: 61 }) })),
    ).toBe("До игры: больше часа");
  });

  it("download estimate comes from the percent speed once there is data", () => {
    const downloading = (percent: number, sinceMs: number) =>
      view("installing", {
        installStage: "downloading",
        installPercent: percent,
        timing: timing({ install: [mark("downloading", -sinceMs, null)] }),
      });
    // 60 с скачивания + 15 с переноса + 100 с запуска.
    expect(left(downloading(50, 60_000))).toBe("До игры ≈ 3 мин");
    expect(left(downloading(40, 5_000))).toBe("До игры: считаем…");
    expect(left(downloading(0, 30_000))).toBe("До игры: считаем…");
    expect(
      left(
        view("installing", {
          installStage: "library",
          timing: timing({ install: [mark("library", -5_000, null)] }),
        }),
      ),
    ).toBe("До игры: считаем…");
    // Перенос: 10 с из нормы 15 с + 100 с запуска.
    expect(
      left(
        view("installing", {
          installStage: "moving",
          timing: timing({ install: [mark("moving", -5_000, null)] }),
        }),
      ),
    ).toBe("До игры ≈ 2 мин");
  });

  it("between percent changes the download estimate only counts down", () => {
    // 1 % пришёл на 18-й секунде, сейчас 36-я: оценка от момента смены (18 × 99 − 18 с),
    // а не растёт каждую секунду, пока процент стоит.
    const v = view("installing", {
      installStage: "downloading",
      installPercent: 1,
      timing: timing({ install: [mark("downloading", -36_000, null)] }),
    });
    expect(
      waitSummary(v, T, { percent: 1, atServerMs: T - 18_000 })?.left,
    ).toBe("До игры ≈ 32 мин");
    // Снимок другого процента не годится — оценка по средней скорости.
    expect(
      waitSummary(v, T, { percent: 0, atServerMs: T - 30_000 })?.left,
    ).toBe("До игры ≈ 42 мин");
  });

  it("the loading screen keeps the download estimate steady while the percent stands", () =>
    withClock(0, () => {
      const v = view("installing", {
        installStage: "downloading",
        installPercent: 1,
        timing: timing({ install: [mark("downloading", -18_000, null)] }),
      });
      renderPlayer(v);
      expect(screen.getByText("До игры ≈ 32 мин")).toBeTruthy();
      act(() => jest.advanceTimersByTime(18_000));
      expect(screen.getByText("До игры ≈ 32 мин")).toBeTruthy();
    }));

  it("space also counts the publishing that always follows it", () => {
    // 15 с места + 120 с копии + 100 с запуска.
    expect(
      left(
        view("installing", {
          installStage: "space",
          timing: timing({ install: [mark("space", 0, null)] }),
        }),
      ),
    ).toBe("До игры ≈ 4 мин");
  });

  it("launch past its norm is «почти готово», without timing there is nothing", () => {
    expect(left(atSteam(110_000))).toBe("До игры: почти готово");
    expect(waitSummary(view("starting", { stage: "steam" }), T)).toBeNull();
  });
});

describe("EGS game loading screen", () => {
  const egs = (state: SessionState, patch: Partial<SessionView> = {}) =>
    view(state, {
      appId: 1800000001,
      gameName: "Alan Wake 2",
      ...patch,
    });

  it("loading steps for an EGS appId have no steam/login", () => {
    expect(stepsOf(egs("starting", { stage: "computer" }), "launch")).toEqual([
      { label: "Готовим компьютер", status: "now" },
      { label: "Входим в Epic и готовим игру", status: "next" },
      { label: "Запускаем игру", status: "next" },
    ]);
    expect(stepsOf(egs("playing", { stage: "loading" }), "launch")).toEqual([
      { label: "Готовим компьютер", status: "done" },
      { label: "Входим в Epic и готовим игру", status: "done" },
      { label: "Запускаем игру", status: "now" },
    ]);

    // Без `timing` у Steam-игры в `starting` подсказка про QR есть всегда — у EGS нет.
    renderPlayer(egs("starting", { stage: "computer", streamReady: true }));
    expect(screen.getByText("Готовим компьютер")).toBeTruthy();
    expect(screen.queryByText("Запускаем Steam")).toBeNull();
    expect(screen.queryByText("Входим в аккаунт")).toBeNull();
    expect(screen.queryByText(qrHint)).toBeNull();
    expect(reveal()).toBeTruthy();
  });

  it("installing an EGS game names Epic, not Steam", () => {
    expect(
      stepsOf(egs("installing", { installStage: "login" }), "install"),
    ).toEqual([
      { label: "Готовим установщик", status: "done" },
      { label: "Входим в Epic Games", status: "now" },
      { label: "Скачиваем игру", status: "next" },
      { label: "Переносим игру в библиотеку", status: "next" },
    ]);
    expect(
      stepsOf(
        egs("installing", { installStage: "downloading", installPercent: 40 }),
        "install",
      )[2],
    ).toEqual({ label: "Скачиваем игру · 40 %", status: "now" });
    expect(
      stepsOf(egs("installing", { installStage: "publishing" }), "install")[3],
    ).toEqual({ label: "Сохраняем игру в библиотеку", status: "now" });

    renderPlayer(egs("installing", { installStage: "login" }));
    expect(screen.getByText("Входим в Epic Games")).toBeTruthy();
    expect(screen.queryByText(/Steam/)).toBeNull();
  });
});

describe("queue in the Android app", () => {
  const hint = /Приложение можно свернуть/;
  const inApp = (version: string, os: string) =>
    Object.assign(window, {
      __TAURI_INTERNALS__: { invoke: async () => ({ version, os }) },
    });
  afterEach(() => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  });

  it("says the app can be minimized from version 0.1.3", async () => {
    inApp("0.1.3", "android");
    renderPlayer(view("queued"));
    expect(await screen.findByText(hint)).toBeTruthy();
  });

  it("says nothing in an older app, on a computer and in a browser", async () => {
    for (const prepare of [
      () => inApp("0.1.2", "android"),
      () => inApp("0.1.3", "macos"),
      () => Reflect.deleteProperty(window, "__TAURI_INTERNALS__"),
    ]) {
      prepare();
      const { unmount } = renderPlayer(view("queued"));
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByText(hint)).toBeNull();
      unmount();
    }
  });
});
