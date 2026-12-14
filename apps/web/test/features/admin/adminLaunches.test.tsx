// Остальные RPC-атомы — полные заглушки `mockRpc`; здесь подменены только вход и запуски.
import { describe, expect, it } from "bun:test";
import type {
  AdminLaunch,
  AdminLaunches,
  AdminLaunchesQuery,
  CurrentUserShape,
} from "@cg/rpc";
import { fireEvent, render, screen, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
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

const meAtom = Atom.make(
  AsyncResult.initial<CurrentUserShape, { readonly _tag: string }>(),
);
const adminPingAtom = Atom.make(
  AsyncResult.success<"pong", { readonly _tag: string }>("pong"),
);

let current: AdminLaunches;
const queries: AdminLaunchesQuery[] = [];
// Значение читается при каждом новом реестре: у каждого теста свой ответ, а запросы
// с тем же ключом всё равно попадают в `queries`.
const adminLaunchesAtom = Atom.family((query: AdminLaunchesQuery) =>
  Atom.make(() => {
    queries.push(query);
    return AsyncResult.success<AdminLaunches, { readonly _tag: string }>(
      current,
    );
  }),
);

mockRpc(() => ({ meAtom, adminPingAtom, adminLaunchesAtom }));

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

const at = (seconds: number) =>
  new Date(Date.UTC(2026, 11, 14, 10, 0, seconds)).toISOString();

const launch = (
  patch: Partial<AdminLaunch> & { sessionId: string; gameName: string },
): AdminLaunch => ({
  appId: 2379780,
  user: "Игрок",
  createdAt: at(0),
  outcome: "played",
  failReason: null,
  brokeAt: null,
  totalMs: 220_000,
  withInstall: false,
  phases: [],
  launchStages: [],
  installStages: [],
  ...patch,
});

const played = launch({
  sessionId: "s-played",
  gameName: "Balatro",
  phases: [
    { phase: "queue", startedAt: at(0), ms: 20_000 },
    { phase: "cloud", startedAt: at(20), ms: 90_000 },
    { phase: "launch", startedAt: at(110), ms: 110_000 },
  ],
  launchStages: [
    { stage: "computer", ms: 30_000 },
    { stage: "steam", ms: 40_000 },
    { stage: "loading", ms: 40_000 },
  ],
});

const failed = launch({
  sessionId: "s-failed",
  gameName: "Valheim",
  outcome: "failed",
  failReason: "Не удалось установить игру",
  brokeAt: { phase: "install", stage: "downloading" },
  totalMs: 400_000,
  withInstall: true,
});

const running = launch({
  sessionId: "s-running",
  gameName: "Peglin",
  outcome: "inProgress",
  totalMs: 45_000,
});

const data = (
  patch: Partial<AdminLaunches["summary"]> = {},
): AdminLaunches => ({
  summary: {
    toPlay: { medianMs: 220_000, p90Ms: 730_000, count: 18 },
    rows: [
      {
        phase: "queue",
        stage: null,
        medianMs: 15_000,
        p90Ms: 40_000,
        count: 7,
      },
      {
        phase: "install",
        stage: null,
        medianMs: 125_000,
        p90Ms: 365_000,
        count: 5,
      },
      {
        phase: "install",
        stage: "downloading",
        medianMs: 120_000,
        p90Ms: 360_000,
        count: 2,
      },
    ],
    notPlayed: 0,
    finished: 18,
    topBreak: null,
    ...patch,
  },
  launches: [played, failed, running],
  games: [
    { appId: 2379780, name: "Balatro" },
    { appId: 892970, name: "Valheim" },
  ],
});

const routeTree = rootRoute.addChildren([adminRoute]);

function renderLaunches(value: AdminLaunches) {
  current = value;
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/admin?tab=launches"] }),
  });
  const initialValues: Array<InitialValue> = [
    [meAtom, AsyncResult.success(admin)],
  ];
  return render(
    <RegistryProvider initialValues={initialValues}>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
}

describe("LaunchesTab", () => {
  it("shows the to-play summary and phase rows", async () => {
    renderLaunches(data());

    expect(await screen.findByText("медиана 3:40")).toBeTruthy();
    expect(screen.getByText("плохие 10% 12:10")).toBeTruthy();
    expect(screen.getByText("18 запусков")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Время по фазам" });
    expect(within(table).getByText("Очередь")).toBeTruthy();
    expect(within(table).getByText("Скачиваем игру")).toBeTruthy();
    expect(queries.at(-1)).toEqual({ period: "week" });
  });

  it("shows the not-played line", async () => {
    renderLaunches(
      data({
        notPlayed: 3,
        finished: 21,
        topBreak: { phase: "install", stage: "downloading", count: 2 },
      }),
    );

    expect(await screen.findByText("Не дошли до игры: 3 из 21")).toBeTruthy();
    expect(screen.getByText("Установка → Скачиваем игру")).toBeTruthy();
  });

  it("launch row expands into phases", async () => {
    renderLaunches(data());

    const row = await screen.findByRole("button", { name: /Balatro/ });
    expect(screen.queryByText("Запуск сервера (облако)")).toBeNull();
    fireEvent.click(row);

    const details = await screen.findByRole("list", {
      name: "Фазы запуска Balatro",
    });
    expect(within(details).getByText("Запуск сервера (облако)")).toBeTruthy();
    expect(within(details).getByText("1:30")).toBeTruthy();
    expect(within(details).getByText("Запускаем Steam")).toBeTruthy();
  });

  it("failed and in-progress labels", async () => {
    renderLaunches(data());

    expect(
      await screen.findByText("ошибка: Не удалось установить игру"),
    ).toBeTruthy();
    expect(
      screen.getByText("на шаге: Установка → Скачиваем игру"),
    ).toBeTruthy();
    expect(screen.getByText("идёт")).toBeTruthy();
  });

  it("filter change re-queries", async () => {
    renderLaunches(data());

    const store = await screen.findByLabelText("Магазин");
    fireEvent.change(store, { target: { value: "epic" } });

    expect(queries.at(-1)).toEqual({ period: "week", store: "epic" });
  });
});
