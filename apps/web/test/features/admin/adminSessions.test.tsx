// RPC подменяется через `mockRpc` (`moduleStubs.ts`). `adminSessionsAtom` — семейный атом,
// ему нужен `Atom.keepAlive`: без подписчика узел `failedOnly: true`, засеянный заранее,
// снимается сразу после монтажа, и значение пропадает до переключения тумблера.
//
// `polls the shared...` ловит двойной опрос: «Сейчас идут» и «История» при `failedOnly:
// false` читают один атом `adminSessionsAtom(false)`, и `setInterval(…, 5000)` должен быть
// один. Перехватываются только вызовы с `timeout === 5000` (умолчание `usePolling`),
// остальные — настоящим таймерам (их использует testing-library в `findByText`/`waitFor`).
import { describe, expect, it, spyOn } from "bun:test";
import type { AdminSession, CurrentUserShape, SessionHealth } from "@cg/rpc";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryProvider } from "@effect/atom-react";
import { mockRpc } from "../../moduleStubs";

/** Элемент `initialValues` у `RegistryProvider` — без своего `any` в этом файле. */
type InitialValue =
  NonNullable<
    Parameters<typeof RegistryProvider>[0]["initialValues"]
  > extends Iterable<infer T>
    ? T
    : never;

type SessionsList = { active: AdminSession[]; recent: AdminSession[] };

const meAtom = Atom.make(
  AsyncResult.initial<CurrentUserShape, { readonly _tag: string }>(),
);
const adminPingAtom = Atom.make(
  AsyncResult.success<"pong", { readonly _tag: string }>("pong"),
);
// `keepAlive` — см. комментарий в начале файла.
const adminSessionsAtom = Atom.family((_failedOnly: boolean) =>
  Atom.keepAlive(
    Atom.make(AsyncResult.initial<SessionsList, { readonly _tag: string }>()),
  ),
);
const adminSessionHealthAtom = Atom.family((_sessionId: string) =>
  Atom.keepAlive(
    Atom.make(AsyncResult.initial<SessionHealth, { readonly _tag: string }>()),
  ),
);
const adminWorkersAtom = Atom.make(AsyncResult.initial());
const sessionSettingsAtom = Atom.make(AsyncResult.initial());
const adminStopSessionAtom = Atom.fn((_arg: unknown) => Effect.succeed(true));
const adminSetDrainingAtom = Atom.fn((_arg: unknown) => Effect.succeed(true));
const updateSessionSettingsAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed(undefined),
);

mockRpc(() => ({
  meAtom,
  adminPingAtom,
  adminSessionsAtom,
  adminSessionHealthAtom,
  adminStopSessionAtom,
  adminStopSessionArgs: (sessionId: string) => ({
    payload: { sessionId },
    reactivityKeys: ["admin"],
  }),
  adminWorkersAtom,
  adminSetDrainingAtom,
  adminSetDrainingArgs: (workerId: string, draining: boolean) => ({
    payload: { workerId, draining },
    reactivityKeys: ["admin"],
  }),
  sessionSettingsAtom,
  updateSessionSettingsAtom,
  updateSessionSettingsArgs: (payload: unknown) => ({
    payload,
    reactivityKeys: ["settings"],
  }),
  // Атомы других вкладок и блоков `/admin`, которые статически тянет
  // `src/routes/admin.tsx`: этому тесту хватает заглушек.
  adminClassesAtom: Atom.make(AsyncResult.initial()),
  adminCreateClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminCreateClassArgs: (name: string) => ({
    payload: { name },
    reactivityKeys: ["admin"],
  }),
  adminRenameClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminRenameClassArgs: (id: string, name: string) => ({
    payload: { id, name },
    reactivityKeys: ["admin"],
  }),
  adminMoveClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminMoveClassArgs: (id: string, direction: "up" | "down") => ({
    payload: { id, direction },
    reactivityKeys: ["admin"],
  }),
  adminDeleteClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminDeleteClassArgs: (id: string) => ({
    payload: { id },
    reactivityKeys: ["admin"],
  }),
  adminSetWorkerClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminSetWorkerClassArgs: (workerId: string, classId: string | null) => ({
    payload: { workerId, classId },
    reactivityKeys: ["admin"],
  }),
  adminGameRequirementsAtom: Atom.family((_appId: number) =>
    Atom.make(AsyncResult.initial()),
  ),
  adminSetGameRequirementsAtom: Atom.fn((_arg: unknown) =>
    Effect.succeed(true),
  ),
  adminSetGameRequirementsArgs: (appId: number, requirements: unknown) => ({
    payload: { appId, requirements },
    reactivityKeys: ["admin"],
  }),
  adminGamesAtom: Atom.make(AsyncResult.initial()),
  adminDeleteGameAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminDeleteGameArgs: (appId: number) => ({
    payload: { appId },
    reactivityKeys: ["admin"],
  }),
  adminInstallsAtom: Atom.make(AsyncResult.initial()),
  adminCancelInstallAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminCancelInstallArgs: (jobId: string) => ({
    payload: { jobId },
    reactivityKeys: ["admin"],
  }),
  adminUsersAtom: Atom.make(AsyncResult.initial()),
  adminSetRoleAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminSetRoleArgs: (userId: string, role: "player" | "admin") => ({
    payload: { userId, role },
    reactivityKeys: ["admin"],
  }),
  adminSetBlockedAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminSetBlockedArgs: (userId: string, blocked: boolean) => ({
    payload: { userId, blocked },
    reactivityKeys: ["admin"],
  }),
  adminResetSteamLoginAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminResetSteamLoginArgs: (userId: string) => ({
    payload: { userId },
    reactivityKeys: ["admin"],
  }),
}));

const { adminRoute } = await import("../../../src/routes/admin");
const { rootRoute } = await import("../../../src/routes/__root");

const admin: CurrentUserShape = {
  id: "u1",
  name: "Админ",
  image: null,
  role: "admin",
  steamId: null,
  email: "admin@example.com",
  emailVerified: true,
};

const session = (
  patch: Partial<AdminSession> & { id: string },
): AdminSession => ({
  userId: "u2",
  userName: "Игрок",
  appId: 1,
  gameName: "Hades",
  workerId: null,
  slot: null,
  state: "playing",
  stage: null,
  createdAt: new Date("2026-10-27T10:00:00Z").toISOString(),
  endedAt: null,
  lastInputAt: null,
  failReason: null,
  queuePosition: null,
  steamDialog: null,
  ...patch,
});

const routeTree = rootRoute.addChildren([adminRoute]);

function renderSessions(sessions: {
  unfiltered: SessionsList;
  failedOnly?: SessionsList;
  health?: readonly [sessionId: string, health: SessionHealth];
}) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({
      initialEntries: ["/admin?tab=sessions"],
    }),
  });
  const initialValues: Array<InitialValue> = [
    [meAtom, AsyncResult.success(admin)],
    [adminSessionsAtom(false), AsyncResult.success(sessions.unfiltered)],
  ];
  if (sessions.failedOnly !== undefined) {
    initialValues.push([
      adminSessionsAtom(true),
      AsyncResult.success(sessions.failedOnly),
    ]);
  }
  if (sessions.health !== undefined) {
    const [sessionId, health] = sessions.health;
    initialValues.push([
      adminSessionHealthAtom(sessionId),
      AsyncResult.success(health),
    ]);
  }
  return render(
    <RegistryProvider initialValues={initialValues}>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
}

describe("SessionsTab", () => {
  it("shows active sessions with the worker column", async () => {
    const active = session({
      id: "s1",
      userName: "Вася",
      gameName: "Hades",
      workerId: "brofrong",
      state: "playing",
    });
    renderSessions({ unfiltered: { active: [active], recent: [] } });

    expect(await screen.findByText("Сейчас идут")).toBeTruthy();
    expect(screen.getByText("Вася")).toBeTruthy();
    expect(screen.getByText("brofrong")).toBeTruthy();
  });

  it("shows the Steam dialog title as a suffix on the stage badge", async () => {
    const active = session({
      id: "s1",
      userName: "Вася",
      gameName: "Hades",
      state: "starting",
      stage: "steam",
      steamDialog: "Error - Steam",
    });
    renderSessions({ unfiltered: { active: [active], recent: [] } });

    expect(
      await screen.findByText("Запускаем Steam · окно Steam: Error - Steam"),
    ).toBeTruthy();
  });

  it("shows the empty state when no one is playing", async () => {
    renderSessions({ unfiltered: { active: [], recent: [] } });
    expect(await screen.findByText("Сейчас никто не играет")).toBeTruthy();
  });

  it("shows the unfiltered empty-history message", async () => {
    renderSessions({ unfiltered: { active: [], recent: [] } });
    expect(await screen.findByText("За 7 дней сессий не было")).toBeTruthy();
  });

  it("filters history to only failed sessions and back, with the reason as a red badge", async () => {
    const ended = session({
      id: "s2",
      userName: "Петя",
      gameName: "Portal 2",
      state: "ended",
      endedAt: new Date("2026-10-26T12:00:00Z").toISOString(),
    });
    const failed = session({
      id: "s3",
      userName: "Коля",
      gameName: "Dota 2",
      state: "failed",
      endedAt: new Date("2026-10-26T13:00:00Z").toISOString(),
      failReason: "Не удалось остановить игровой сервер",
    });
    renderSessions({
      unfiltered: { active: [], recent: [ended, failed] },
      failedOnly: { active: [], recent: [failed] },
    });

    expect(await screen.findByText("История за 7 дней")).toBeTruthy();
    expect(screen.getByText("Петя")).toBeTruthy();
    expect(screen.getByText("Коля")).toBeTruthy();

    const toggle = screen.getByRole("button", { name: "Только сбои" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);

    expect(
      await screen.findByText("Не удалось остановить игровой сервер"),
    ).toBeTruthy();
    expect(screen.getByText("Коля")).toBeTruthy();
    expect(screen.queryByText("Петя")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    // Назад: тумблер выключен — снова обе строки, реакция на отключённый фильтр.
    fireEvent.click(toggle);
    expect(await screen.findByText("Петя")).toBeTruthy();
    expect(screen.getByText("Коля")).toBeTruthy();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  describe("lags of a session", () => {
    const ended = session({
      id: "s2",
      userName: "Петя",
      gameName: "Megabonk",
      state: "ended",
      endedAt: new Date("2026-10-27T10:10:00Z").toISOString(),
    });
    const at = (seconds: number) =>
      new Date(
        Date.parse("2026-10-27T10:00:00Z") + seconds * 1000,
      ).toISOString();
    const point = (seconds: number, lossPercent: number) => ({
      at: at(seconds),
      fps: 60,
      encodedFps: 60,
      lossPercent,
      rttMs: 12,
      jitterMs: 4,
      decodeMs: 3,
      framesDropped: 0,
      mbps: 18,
      gpuPercent: 40,
      cpuPercent: 30,
    });
    const open = async (health: SessionHealth) => {
      renderSessions({
        unfiltered: { active: [], recent: [ended] },
        health: ["s2", health],
      });
      fireEvent.click(await screen.findByRole("button", { name: "Лаги" }));
      await screen.findByText("Лаги: Megabonk");
    };

    it("names shares and bad spans, and reads values under the pointer", async () => {
      await open({
        stream: [point(0, 0), point(5, 7), point(10, 7), point(15, 0)],
        game: [0, 5, 10, 15].map((s) => ({ at: at(s), fps: 60, maxGapMs: 18 })),
      });
      expect(
        screen.getByText("Лагает сеть").parentElement?.textContent,
      ).toContain("50 % времени");
      expect(screen.getByText("Лагает сеть: потери 7 %").textContent).toContain(
        "13:00:05–13:00:15",
      );
      const lane = (name: string) =>
        screen.getByRole("img", { name }).querySelectorAll("rect").length;
      expect(lane("Лаги: Сеть")).toBe(2);
      expect(lane("Лаги: Игра")).toBe(0);

      const area = screen.getByTestId("health-pointer");
      area.getBoundingClientRect = () => ({ left: 0, width: 400 }) as DOMRect;
      fireEvent.pointerMove(area, { clientX: 150 });
      expect(
        screen.getAllByText("Лагает сеть: потери 7 %", { exact: false }),
      ).toHaveLength(2);
      expect(screen.getByText("7 %")).toBeTruthy();
      fireEvent.pointerLeave(area);
      expect(screen.queryByText("7 %")).toBeNull();
    });

    it("says why there is nothing to show", async () => {
      await open({ stream: [], game: [] });
      expect(screen.getByText(/^Замеров нет/)).toBeTruthy();
    });

    it("warns that game lags are unknown without the server's frames", async () => {
      await open({ stream: [point(0, 0)], game: [] });
      expect(screen.getByText(/^Сервер не прислал кадры игры/)).toBeTruthy();
      expect(screen.getByText("Лагов не было")).toBeTruthy();
    });
  });

  it("polls the shared active/history request only once (regression: it used to poll twice)", async () => {
    // Приёмы те же, что у «sets up a 30s setInterval...» в `appPages.test.tsx`: свой
    // узкий интерфейс вместо перегрузок DOM/Node/Bun, перехват только нужного таймаута,
    // остальное — настоящим таймерам (их использует сама testing-library).
    interface IntervalGlobals {
      setInterval(handler: () => void, timeout?: number): number;
      clearInterval(id?: number): void;
    }
    const globals = globalThis as unknown as IntervalGlobals;
    const realSetInterval = globals.setInterval.bind(globals);
    const realClearInterval = globals.clearInterval.bind(globals);
    const pollIntervalId = 555_555;
    let pollSetupCalls = 0;

    const setIntervalSpy = spyOn(globals, "setInterval").mockImplementation(
      (handler, timeout) => {
        if (timeout === 5000) {
          pollSetupCalls += 1;
          return pollIntervalId;
        }
        return realSetInterval(handler, timeout);
      },
    );
    const clearIntervalSpy = spyOn(globals, "clearInterval").mockImplementation(
      (id) => {
        if (id !== pollIntervalId) realClearInterval(id);
      },
    );

    try {
      renderSessions({ unfiltered: { active: [], recent: [] } });
      expect(await screen.findByText("Сейчас никто не играет")).toBeTruthy();

      // «Сейчас идут» и «История» (не отфильтрованная) читают один и тот же атом —
      // должен стоять ровно один `setInterval(…, 5000)`, не два.
      expect(pollSetupCalls).toBe(1);
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
    }
  });
});
