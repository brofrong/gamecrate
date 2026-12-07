// `/launch/$appId` — новая игра, пока прошлая сессия игрока ещё завершается: экран
// загрузки с «Завершаем прошлую сессию…», `session.start` — только когда живой поток
// `activeSessionAtom` скажет, что прошлой больше нет (или она не завершается), ровно
// один раз; «Отменить» уходит в `/app` без запуска.
//
// `../src/rpc` подменяется целиком (`mock.module` глобален на прогон — полный набор
// имён из `rpcStub()`, см. `moduleStubs.ts`). `activeSessionAtom` — писуемый атом:
// `Driver` пушит в него новые значения, как это делал бы поток `session.watchActive`.
import { describe, expect, it, mock } from "bun:test";
import type { GameView, SessionView } from "@cg/rpc";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Cause, Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import { StrictMode } from "react";
import { rpcStub } from "./moduleStubs";

type Active = AsyncResult.AsyncResult<
  SessionView | null,
  { readonly _tag: string }
>;
const activeSessionAtom = Atom.make<Active>(AsyncResult.initial());
const gameAtom = Atom.family((_appId: number) =>
  Atom.make(AsyncResult.initial<GameView, { readonly _tag: string }>()),
);
// Каждый вызов `session.start` — сюда; ошибку на время теста задаёт `startFailure`.
const startCalls: Array<unknown> = [];
let startFailure: { readonly _tag: string } | null = null;
const startSessionAtom = Atom.fn((arg: unknown) => {
  startCalls.push(arg);
  return startFailure !== null
    ? Effect.fail(startFailure)
    : Effect.succeed({ id: "new-session" });
});

mock.module("../src/rpc", () => ({
  ...rpcStub(),
  activeSessionAtom,
  gameAtom,
  startSessionAtom,
}));

const { launchRoute } = await import("../src/routes/launch.$appId");
const { rootRoute } = await import("../src/routes/__root");

const appId = 1086940;

const game = (patch: Partial<GameView> = {}): GameView => ({
  appId,
  name: "Baldur's Gate 3",
  coverUrl: "https://example.com/cover.jpg",
  cloud: { _tag: "Ready" },
  protonTier: "platinum",
  inLibrary: true,
  playtimeMinutes: 0,
  sizeBytes: null,
  lastSession: null,
  sessions: [],
  details: null,
  achievements: { _tag: "None" },
  available: true,
  own: null,
  ...patch,
});

/** Прошлая сессия другой игры, которую уже останавливают. */
const stopping: SessionView = {
  id: "old-session",
  appId: 1900000001,
  gameName: "Ocarina of Time",
  state: "stopping",
  streamReady: false,
  failReason: null,
  idleDeadline: null,
  installPercent: null,
  stage: "visible",
  installStage: null,
  hadInstall: false,
  timing: null,
  playedSeconds: 600,
  previousPlayedAt: null,
  createdAt: "2026-12-07T09:00:00.000Z",
  queue: null,
  limit: null,
  stopRequested: true,
  installExpected: false,
};

// Заглушки соседних страниц: проверяется только, куда ушёл переход.
const page = (path: string, text: string) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: () => <p>{text}</p>,
  });
const routeTree = rootRoute.addChildren([
  launchRoute,
  page("/", "landing"),
  page("/app", "library"),
  page("/session/$id", "session page"),
]);

function renderLaunch(active: Active) {
  startCalls.length = 0;
  const api: { set?: (v: Active) => void } = {};
  function Driver() {
    const set = useAtomSet(activeSessionAtom);
    api.set = set;
    return null;
  }
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [`/launch/${appId}`] }),
  });
  render(
    // StrictMode — двойной запуск эффектов не должен дать второй `session.start`.
    <StrictMode>
      <RegistryProvider
        initialValues={[
          [activeSessionAtom, active],
          [gameAtom(appId), AsyncResult.success(game())],
        ]}
      >
        <Driver />
        <RouterProvider router={router} />
      </RegistryProvider>
    </StrictMode>,
  );
  const emit = (v: SessionView | null) =>
    act(() => api.set?.(AsyncResult.success(v)));
  return { router, emit };
}

describe("launch wait", () => {
  it("waits while the previous session is finishing, then starts and opens the new session", async () => {
    const { router, emit } = renderLaunch(AsyncResult.success(stopping));

    expect(await screen.findByText("Завершаем прошлую сессию…")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Baldur's Gate 3" }),
    ).toBeTruthy();
    // Повтор того же состояния (поток присылает его заново) — всё ещё ждём.
    emit(stopping);
    expect(startCalls).toHaveLength(0);

    emit(null);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/session/new-session"),
    );
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0]).toMatchObject({ payload: { appId } });

    // Новые значения потока (новая сессия, повтор `null`) второго запуска не дают.
    emit(null);
    expect(startCalls).toHaveLength(1);
  });

  it("cancel leaves without starting", async () => {
    const { router, emit } = renderLaunch(AsyncResult.success(stopping));

    fireEvent.click(await screen.findByRole("button", { name: "Отменить" }));
    expect(await screen.findByText("Отменить запуск игры?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Да, отменить" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    emit(null);
    expect(await screen.findByText("library")).toBeTruthy();
    expect(startCalls).toHaveLength(0);
  });

  it("leaving before the previous session ends starts nothing", async () => {
    const { router, emit } = renderLaunch(AsyncResult.success(stopping));
    await screen.findByText("Завершаем прошлую сессию…");

    await act(() => router.navigate({ to: "/app" }));
    expect(await screen.findByText("library")).toBeTruthy();
    emit(null);
    expect(startCalls).toHaveLength(0);
  });

  it("starts right away when there is no active session", async () => {
    const { router } = renderLaunch(AsyncResult.success(null));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/session/new-session"),
    );
    expect(startCalls).toHaveLength(1);
  });

  it("start error goes back to the library", async () => {
    startFailure = { _tag: "NoServer" };
    try {
      const { router } = renderLaunch(AsyncResult.success(null));
      await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
      expect(startCalls).toHaveLength(1);
    } finally {
      startFailure = null;
    }
  });

  it("guest goes to the landing", async () => {
    const { router } = renderLaunch(
      AsyncResult.failure(Cause.fail({ _tag: "Unauthorized" })),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(startCalls).toHaveLength(0);
  });
});
