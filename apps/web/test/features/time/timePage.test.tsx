import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type {
  CurrentUserShape,
  MonthAchievements,
  SessionView,
  TimeSummary,
} from "@cg/rpc";
import { RegistryProvider } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Cause, Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  currentMonth,
  formatMonth,
  monthShift,
} from "../../../src/shared/lib/formatTime";
import { mockRpc } from "../../moduleStubs";

type Failure = { readonly _tag: string };

const meAtom = Atom.make(AsyncResult.initial<CurrentUserShape, Failure>());
const activeSessionAtom = Atom.make(
  AsyncResult.success<SessionView | null, Failure>(null),
);
// `keepAlive`: соседний месяц засевается до того, как на него подпишется страница.
const timeSummaryAtom = Atom.family((_month: string) =>
  Atom.keepAlive(Atom.make(AsyncResult.initial<TimeSummary, Failure>())),
);
const monthAchievementsAtom = Atom.family((_month: string) =>
  Atom.keepAlive(Atom.make(AsyncResult.initial<MonthAchievements, Failure>())),
);
const started: number[] = [];

const siteEvents: Array<string> = [];

mockRpc(() => ({
  siteEventAtom: Atom.fn((arg: { payload: { what: string } }) =>
    Effect.sync(() => {
      siteEvents.push(arg.payload.what);
      return 0;
    }),
  ),
  meAtom,
  activeSessionAtom,
  timeSummaryAtom,
  monthAchievementsAtom,
  startSessionAtom: Atom.fn((arg: { payload: { appId: number } }) =>
    Effect.sync(() => {
      started.push(arg.payload.appId);
      return { id: "s1" };
    }),
  ),
}));

const { appRoute, appTimeRoute } = await import("../../../src/routes/app");
const { rootRoute } = await import("../../../src/routes/__root");
const routeTree = rootRoute.addChildren([appRoute.addChildren([appTimeRoute])]);

afterEach(() => {
  cleanup();
  started.length = 0;
});

const month = currentMonth(new Date());
const past = monthShift(month, -1);
const [pastYear = 0, pastMonth = 1] = past.split("-").map(Number);

const session = (
  day: number,
  hour: number,
  minutes: number,
  appId = 1,
): TimeSummary["sessions"][number] => {
  const start = new Date(pastYear, pastMonth - 1, day, hour);
  return {
    sessionId: `s-${day}-${hour}`,
    appId,
    name: appId === 1 ? "Hades" : "Celeste",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + minutes * 60_000).toISOString(),
    minutes,
  };
};

const empty = (of: string): TimeSummary => ({
  month: of,
  totalMinutes: 0,
  previousMinutes: 0,
  sessionCount: 0,
  byGame: [],
  sessions: [],
});

const played: TimeSummary = {
  ...empty(past),
  totalMinutes: 130,
  previousMinutes: 70,
  sessionCount: 3,
  byGame: [
    { appId: 1, name: "Hades", minutes: 100, coverUrl: "", playable: true },
    { appId: 2, name: "Celeste", minutes: 30, coverUrl: "", playable: false },
  ],
  sessions: [session(12, 20, 60), session(5, 21, 30, 2), session(5, 18, 40)],
};

const renderTime = (
  path: string,
  options: {
    summaries?: ReadonlyArray<TimeSummary>;
    failed?: string;
    achievements?: MonthAchievements;
  } = {},
) => {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  return render(
    <RegistryProvider
      initialValues={[
        [
          meAtom,
          AsyncResult.success({
            id: "u1",
            name: "Gamer",
            image: null,
            role: "player",
            steamId: "7656",
            email: null,
            emailVerified: false,
          }),
        ],
        ...(options.summaries ?? []).map(
          (s) => [timeSummaryAtom(s.month), AsyncResult.success(s)] as const,
        ),
        ...(options.failed !== undefined
          ? [
              [
                timeSummaryAtom(options.failed),
                AsyncResult.failure(Cause.fail({ _tag: "Boom" })),
              ] as const,
            ]
          : []),
        ...(options.achievements !== undefined
          ? [
              [
                monthAchievementsAtom(past),
                AsyncResult.success(options.achievements),
              ] as const,
            ]
          : []),
      ]}
    >
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
};

describe("TimePage", () => {
  it("итоги: время, дни, сессии и сравнение с прошлым месяцем", async () => {
    renderTime(`/app/time?month=${past}`, { summaries: [played] });
    const hero = within(
      await screen.findByRole("region", { name: "Итоги месяца" }),
    );
    expect(hero.getByText("2 ч 10 м")).toBeTruthy();
    expect(hero.getByText("2 дня с игрой · 3 сессии")).toBeTruthy();
    expect(hero.getByText(/на 1 ч больше, чем в/)).toBeTruthy();
    expect(hero.getByText("Главная игра месяца: Hades")).toBeTruthy();
  });

  it("«Играть» запускает игру; ушедшую из библиотеки запустить нельзя", async () => {
    renderTime(`/app/time?month=${past}`, { summaries: [played] });
    const games = within(
      await screen.findByRole("region", { name: "Игры месяца" }),
    );
    expect(games.queryByRole("button", { name: "Играть: Celeste" })).toBeNull();
    fireEvent.click(games.getByRole("button", { name: "Играть: Hades" }));
    expect(started).toEqual([1]);
  });

  it("день в календаре оставляет в дневнике только его, повторное нажатие возвращает все", async () => {
    renderTime(`/app/time?month=${past}`, { summaries: [played] });
    const day = await screen.findByRole("button", { name: /^5 .*: 1 ч 10 м$/ });
    expect(screen.getAllByTestId("time-visit")).toHaveLength(3);
    fireEvent.click(day);
    expect(screen.getAllByTestId("time-visit")).toHaveLength(2);
    expect(day.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(day);
    expect(screen.getAllByTestId("time-visit")).toHaveLength(3);
  });

  it("прошлый месяц в адресе не гасит раздел в меню", async () => {
    renderTime(`/app/time?month=${past}`, { summaries: [played] });
    await screen.findByRole("region", { name: "Итоги месяца" });
    for (const link of screen.getAllByRole("link", { name: "Время" }))
      expect(link.getAttribute("aria-current")).toBe("page");
  });

  it("день без игры нажать нельзя", async () => {
    renderTime(`/app/time?month=${past}`, { summaries: [played] });
    const day = await screen.findByRole("button", { name: /^6 .*: не играл$/ });
    expect(day.hasAttribute("disabled")).toBe(true);
  });

  it("смена месяца сбрасывает выбранный день", async () => {
    const before = monthShift(past, -1);
    renderTime(`/app/time?month=${past}`, {
      summaries: [played, empty(before)],
    });
    fireEvent.click(
      await screen.findByRole("button", { name: /^5 .*: 1 ч 10 м$/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Предыдущий месяц" }));
    expect(await screen.findByText(formatMonth(before))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Следующий месяц" }));
    expect(await screen.findAllByTestId("time-visit")).toHaveLength(3);
  });

  it("вперёд дальше текущего месяца нельзя", async () => {
    renderTime("/app/time", { summaries: [empty(month)] });
    const forward = await screen.findByRole("button", {
      name: "Следующий месяц",
    });
    expect(forward.hasAttribute("disabled")).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Предыдущий месяц" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("битый и будущий месяц в адресе — текущий месяц", async () => {
    for (const bad of ["привет", "2999-01"]) {
      renderTime(`/app/time?month=${bad}`, { summaries: [empty(month)] });
      expect(await screen.findByText(formatMonth(month))).toBeTruthy();
      cleanup();
    }
  });

  it("пустой месяц зовёт играть", async () => {
    renderTime(`/app/time?month=${past}`, { summaries: [empty(past)] });
    expect(
      await screen.findByText("В этом месяце ты ещё не играл"),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Что сейчас в тренде" }),
    ).toBeTruthy();
  });

  it("загрузка и ошибка не выдают себя за пустой месяц", async () => {
    renderTime(`/app/time?month=${past}`);
    expect(await screen.findByRole("heading", { name: "Время" })).toBeTruthy();
    expect(screen.queryByText("В этом месяце ты ещё не играл")).toBeNull();
    cleanup();

    renderTime(`/app/time?month=${past}`, { failed: past });
    expect(
      await screen.findByText("Не удалось связаться с сервером"),
    ).toBeTruthy();
    expect(screen.queryByText("В этом месяце ты ещё не играл")).toBeNull();
  });

  it("достижения месяца; закрытый профиль — подсказка", async () => {
    renderTime(`/app/time?month=${past}`, {
      summaries: [played],
      achievements: {
        _tag: "Ready",
        unlocked: [
          {
            appId: 1,
            gameName: "Hades",
            apiName: "a",
            name: "Побег",
            description: "Выбраться",
            icon: "https://icons.test/a.jpg",
            unlockedAt: new Date(pastYear, pastMonth - 1, 12, 21).toISOString(),
          },
        ],
      },
    });
    expect(
      await screen.findByRole("heading", { name: "Достижения месяца · 1" }),
    ).toBeTruthy();
    expect(screen.getByText("Побег")).toBeTruthy();
    cleanup();

    renderTime(`/app/time?month=${past}`, {
      summaries: [played],
      achievements: { _tag: "Private" },
    });
    expect(
      await screen.findByText(/Steam скрывает твои достижения/),
    ).toBeTruthy();
  });

  it("карточка месяца: без canvas диалог честно говорит, что не вышло", async () => {
    renderTime(`/app/time?month=${past}`, { summaries: [played] });
    fireEvent.click(
      await screen.findByRole("button", { name: "Поделиться месяцем" }),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(
      await screen.findByText(/Не получилось собрать картинку/),
    ).toBeTruthy();
  });

  it("скачал или отправил картинку — ачивка", async () => {
    // Рисовать в тестах нечем: любой вызов контекста ничего не делает, PNG пустой.
    const context: unknown = new Proxy(
      {},
      {
        get: (_, name) =>
          name === "measureText"
            ? () => ({ width: 10 })
            : () => ({ addColorStop: () => undefined }),
        set: () => true,
      },
    );
    // И обложки в тестах не грузятся: каждая сразу «не нашлась».
    const RealImage = globalThis.Image;
    globalThis.Image = class extends RealImage {
      override set src(_: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("error")));
      }
    };
    const canvas = HTMLCanvasElement.prototype;
    const spies = [
      spyOn(canvas, "getContext").mockReturnValue(context as null),
      spyOn(canvas, "toBlob").mockImplementation((done) =>
        done(new Blob(["png"], { type: "image/png" })),
      ),
    ];
    const share = { canShare: () => true, share: () => Promise.resolve() };
    Object.assign(navigator, share);
    // happy-dom перешёл бы по ссылке «Скачать», и следующие файлы прогона остались бы без адреса.
    const stay = (event: Event) => event.preventDefault();
    document.addEventListener("click", stay);
    try {
      renderTime(`/app/time?month=${past}`, { summaries: [played] });
      fireEvent.click(
        await screen.findByRole("button", { name: "Поделиться месяцем" }),
      );
      siteEvents.length = 0;
      fireEvent.click(await screen.findByRole("link", { name: "Скачать" }));
      expect(siteEvents).toEqual(["month-card"]);
      fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
      expect(siteEvents).toEqual(["month-card", "month-card"]);
    } finally {
      document.removeEventListener("click", stay);
      globalThis.Image = RealImage;
      for (const spy of spies) spy.mockRestore();
      for (const key of Object.keys(share))
        Reflect.deleteProperty(navigator, key);
    }
  });
});
