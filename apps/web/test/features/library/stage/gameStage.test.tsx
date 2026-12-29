// Что сцена показывает и куда ведут её кнопки. Размеров в happy-dom нет — движение проверяют
// `stageGeometry.test.ts` и браузер.
import { beforeEach, describe, expect, it } from "bun:test";
import type { GameView, RecentEntry, SessionView } from "@cg/rpc";
import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { mockRpc } from "../../../moduleStubs";

type Fails = { readonly _tag: string };

const activeSessionAtom = Atom.make<
  AsyncResult.AsyncResult<SessionView | null, Fails>
>(AsyncResult.initial());
const recentAtom = Atom.make(
  AsyncResult.initial<ReadonlyArray<RecentEntry>, Fails>(),
);
const gameAtom = Atom.family((_appId: number) =>
  Atom.make(AsyncResult.initial<GameView, Fails>()),
);
let planFetches = 0;
const accountPlanAtom = Atom.make(() => {
  planFetches += 1;
  return AsyncResult.initial();
});
let stopped: Array<unknown> = [];
let started: Array<unknown> = [];
const stopSessionAtom = Atom.fn((arg: unknown) => {
  stopped.push(arg);
  return Effect.succeed(undefined);
});
const startSessionAtom = Atom.fn((arg: unknown) => {
  started.push(arg);
  return Effect.succeed({ id: "new-session" });
});

mockRpc(() => ({
  activeSessionAtom,
  recentAtom,
  gameAtom,
  accountPlanAtom,
  stopSessionAtom,
  startSessionAtom,
  startSessionArgs: (appId: number) => ({ payload: { appId } }),
}));

const { GameStage } =
  await import("../../../../src/features/library/stage/GameStage");

const session = (patch: Partial<SessionView> = {}): SessionView => ({
  id: "s1",
  appId: 1086940,
  gameName: "Baldur's Gate 3",
  state: "playing",
  streamReady: true,
  failReason: null,
  idleDeadline: null,
  installPercent: null,
  stage: "visible",
  installStage: null,
  hadInstall: false,
  timing: null,
  playedSeconds: 3600,
  previousPlayedAt: null,
  createdAt: "2026-10-23T10:00:00.000Z",
  queue: null,
  limit: null,
  stopRequested: false,
  installExpected: false,
  streamToken: null,
  steamDialog: null,
  ...patch,
});

const hades: RecentEntry = {
  appId: 1145360,
  name: "Hades",
  coverUrl: "https://example.com/hades.jpg",
  cloud: { _tag: "Ready" },
  lastPlayedAt: "2026-10-22T10:00:00.000Z",
  lastDurationMinutes: 80,
};

const hadesView = (patch: Partial<GameView> = {}): GameView => ({
  appId: 1145360,
  name: "Hades",
  coverUrl: "https://example.com/hades.jpg",
  cloud: { _tag: "Ready" },
  protonTier: "platinum",
  inLibrary: true,
  playtimeMinutes: 80,
  sizeBytes: null,
  lastSession: null,
  sessions: [],
  details: null,
  achievements: { _tag: "None" },
  available: true,
  own: null,
  ...patch,
});

let setActive: (view: SessionView | null) => void;

function Layout() {
  const set = useAtomSet(activeSessionAtom);
  setActive = (view) => set(AsyncResult.success(view));
  const { pathname } = useLocation();
  return (
    <>
      <p data-testid="path">{pathname}</p>
      <GameStage page={pathname} />
      <Outlet />
    </>
  );
}

function show(
  path: string,
  values: {
    active?: SessionView | null;
    recent?: ReadonlyArray<RecentEntry>;
    game?: AsyncResult.AsyncResult<GameView, Fails>;
  } = {},
) {
  const root = createRootRoute({ component: Layout });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "$",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <RegistryProvider
      initialValues={[
        [activeSessionAtom, AsyncResult.success(values.active ?? null)],
        [recentAtom, AsyncResult.success(values.recent ?? [])],
        [
          gameAtom(hades.appId),
          values.game ?? AsyncResult.success(hadesView()),
        ],
      ]}
    >
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
}

const running = () => screen.findByRole("region", { name: "Запущенная игра" });
const path = () => screen.getByTestId("path").textContent;
const click = (element: Element) =>
  act(async () => {
    fireEvent.click(element);
  });

beforeEach(() => {
  stopped = [];
  started = [];
});

describe("GameStage: идёт сессия", () => {
  const cases: ReadonlyArray<[string, Partial<SessionView>, string]> = [
    ["игра запущена", {}, "Вернуться в игру"],
    ["загрузка", { state: "installing", stage: null }, "Открыть загрузку"],
    ["очередь", { state: "queued", stage: null }, "Открыть"],
    [
      "вопрос Steam",
      {
        state: "starting",
        stage: null,
        streamReady: false,
        steamDialog: {} as SessionView["steamDialog"],
      },
      "Играть",
    ],
  ];
  for (const [name, patch, button] of cases) {
    it(`${name}: «${button}» открывает сессию`, async () => {
      show("/app", { active: session(patch) });
      const stage = await running();
      await click(within(stage).getByRole("button", { name: button }));
      expect(path()).toBe("/session/s1");
    });
  }

  for (const page of ["/app/trending", "/app/time", "/app/game/620"]) {
    it(`видна и на ${page}`, async () => {
      show(page, { active: session() });
      const stage = await running();
      expect(within(stage).getByText("Baldur's Gate 3")).toBeTruthy();
      expect(
        within(stage).getByRole("button", { name: "Вернуться в игру" }),
      ).toBeTruthy();
    });
  }

  it("«Завершить» останавливает только со второго нажатия", async () => {
    show("/app", { active: session() });
    const stage = await running();
    await click(within(stage).getByRole("button", { name: "Завершить" }));
    expect(stopped).toEqual([]);
    await click(within(stage).getByRole("button", { name: "Точно?" }));
    expect(stopped).toEqual([{ payload: { sessionId: "s1" } }]);
  });

  it("завершается — кнопок нет", async () => {
    show("/app", { active: session({ stopRequested: true }) });
    const stage = await running();
    expect(within(stage).getByText("Завершается…")).toBeTruthy();
    expect(within(stage).queryAllByRole("button")).toHaveLength(0);
  });

  it("новая загрузка не едет назад от полной заливки: слой свой", async () => {
    show("/app", { active: session({ state: "queued", stage: null }) });
    const stage = await running();
    const fill = () => within(stage).getByTestId("stage-fill");
    const queued = fill();
    act(() => setActive(session({ state: "installing", stage: null })));
    const loading = fill();
    expect(loading).not.toBe(queued);
    // Готово — тот же слой, заливка растворяется.
    act(() => setActive(session()));
    expect(fill()).toBe(loading);
  });

  it("остаток часов перезапрашивается, когда игра началась и закончилась", async () => {
    planFetches = 0;
    show("/app", { active: null, recent: [hades] });
    await screen.findByRole("region", { name: "Последняя игра" });
    const before = planFetches;
    act(() => setActive(session()));
    expect(planFetches).toBe(before + 1);
    act(() => setActive(null));
    expect(planFetches).toBe(before + 2);
  });

  it("название ведёт на страницу игры", async () => {
    show("/app", { active: session() });
    const link = within(await running()).getByRole("link", {
      name: "Baldur's Gate 3",
    });
    expect(link.getAttribute("href")).toBe("/app/game/1086940");
  });

  it("игра закончилась — на «Моих играх» остаётся последняя, в других разделах ничего", async () => {
    show("/app/time", { active: session(), recent: [hades] });
    await running();
    act(() => setActive(null));
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("широкой картинки нет — берётся следующая, а без картинок остаётся градиент", async () => {
    show("/app", { active: session() });
    const stage = await running();
    const image = () => stage.querySelector("img");
    expect(image()?.src).toContain("library_hero.jpg");
    for (const next of ["/hero.jpg", "/header.jpg", "/steam-art/"]) {
      fireEvent.error(image()!);
      expect(image()?.src).toContain(next);
    }
    fireEvent.error(image()!);
    expect(image()).toBeNull();
    expect(stage.querySelector(".stage-gradient")).not.toBeNull();
  });
});

describe("GameStage: сессии нет", () => {
  const last = () => screen.findByRole("region", { name: "Последняя игра" });

  it("«Играть» запускает последнюю игру", async () => {
    show("/app", { recent: [hades] });
    const stage = await last();
    await click(within(stage).getByRole("button", { name: "Играть: Hades" }));
    expect(started).toEqual([{ payload: { appId: 1145360 } }]);
    expect(path()).toBe("/session/new-session");
  });

  it("игра с риском — сначала вопрос", async () => {
    show("/app", {
      recent: [hades],
      game: AsyncResult.success(hadesView({ risk: { _tag: "Borked" } })),
    });
    const stage = await last();
    await click(within(stage).getByRole("button", { name: "Играть: Hades" }));
    expect(started).toEqual([]);
    await click(screen.getByRole("button", { name: "Всё равно запустить" }));
    expect(started).toHaveLength(1);
  });

  it("страница игры не загрузилась — «Открыть» ведёт на неё", async () => {
    show("/app", {
      recent: [hades],
      game: AsyncResult.fail({ _tag: "RpcClientError" }),
    });
    const link = within(await last()).getByRole("link", { name: "Открыть" });
    expect(link.getAttribute("href")).toBe("/app/game/1145360");
  });

  it("в других разделах и без недавних игр сцены нет", async () => {
    show("/app/trending", { recent: [hades] });
    await screen.findByTestId("path");
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("недавних нет — сцены нет", async () => {
    show("/app");
    await screen.findByTestId("path");
    expect(screen.queryByRole("region")).toBeNull();
  });
});
