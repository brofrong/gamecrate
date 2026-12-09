// Вкладка «Логи» (`/admin?tab=logs`, Task 11): список снизу вверх, ссылка-переход с
// фильтром сессии (follow выключен, когда в адресе есть `to`), «следить» опрашивает
// `afterId`, пустой период, ссылка «Логи» в строке сессии.
//
// `adminLogsListAtom` в этом файле — не реактивный запрос (как остальные в `rpcStub()`),
// а вызываемая вручную мутация (`useAtomSet(…, { mode: "promiseExit" })`, см. `rpc.ts`).
// Поэтому свой `Atom.fn`, который запоминает переданные запросы в `logsCalls` (для
// проверки `sessionId`/`from`/`to`) и отвечает тем, что положили в `nextPage`.
//
// `setInterval`/`clearInterval` спаим тем же приёмом, что и «polls the shared…» в
// `adminSessions.test.tsx`: перехватываем только вызовы с нужным таймаутом
// (`LOGS_FOLLOW_INTERVAL_MS`), остальное — настоящим таймерам.
import { describe, expect, it, mock, spyOn } from "bun:test";
import type {
  AdminLogLine,
  AdminLogsPage,
  AdminLogsQuery,
  AdminSession,
  CurrentUserShape,
} from "@cg/rpc";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { RegistryProvider } from "@effect/atom-react";
import { Cause, Effect, Option } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { LOGS_FOLLOW_INTERVAL_MS } from "../src/components/admin/logsSearch";
import { rpcStub } from "./moduleStubs";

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
type SessionsList = { active: AdminSession[]; recent: AdminSession[] };
const adminSessionsAtom = Atom.family((_failedOnly: boolean) =>
  Atom.keepAlive(
    Atom.make(AsyncResult.initial<SessionsList, { readonly _tag: string }>()),
  ),
);

const logsCalls: AdminLogsQuery[] = [];
let nextPage: AdminLogsPage = { lines: [], hasOlder: false };
// Тест гонки фильтров должен отвечать на запросы не в порядке их отправки — пока
// `manualLogsResponses` включён, ответ копится в `pendingLogsCalls` и тест резолвит
// его сам, вместо немедленного `Effect.sync`, который используют остальные тесты.
let manualLogsResponses = false;
let pendingLogsCalls: Array<{
  payload: AdminLogsQuery;
  resolve: (page: AdminLogsPage) => void;
}> = [];
// `useAtomSet(…)(arg)` передаёт в `Atom.fn` весь `{ payload, reactivityKeys }`, не
// только `payload` — как и настоящий `Api.mutation` (см. `adminStopSessionArgs` и т.п.
// в `rpc.ts`, вызываемые через такой же объект).
const adminLogsListAtom = Atom.fn((arg: { payload: AdminLogsQuery }) => {
  logsCalls.push(arg.payload);
  if (!manualLogsResponses) return Effect.sync(() => nextPage);
  return Effect.promise(
    () =>
      new Promise<AdminLogsPage>((resolve) => {
        pendingLogsCalls.push({ payload: arg.payload, resolve });
      }),
  );
});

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
  adminPingAtom,
  adminSessionsAtom,
  adminLogsListAtom,
  errorTag,
  resultErrorTag,
}));

const { adminRoute } = await import("../src/routes/admin");
const { rootRoute } = await import("../src/routes/__root");

const admin: CurrentUserShape = {
  id: "u1",
  name: "Админ",
  image: null,
  role: "admin",
  steamId: null,
  email: "admin@example.com",
  emailVerified: true,
};

const line = (patch: Partial<AdminLogLine> & { id: number }): AdminLogLine => ({
  at: "2026-12-08T10:00:00.000Z",
  source: "agent",
  stream: null,
  level: "Info",
  message: `сообщение ${patch.id}`,
  fields: null,
  workerId: null,
  sessionId: null,
  installJobId: null,
  cloudServer: null,
  ...patch,
});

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
  createdAt: new Date("2026-12-08T09:00:00Z").toISOString(),
  endedAt: null,
  lastInputAt: null,
  failReason: null,
  queuePosition: null,
  steamDialog: null,
  ...patch,
});

const routeTree = rootRoute.addChildren([adminRoute]);

function renderAdmin(initialEntry: string, extra: Array<InitialValue> = []) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  const initialValues: Array<InitialValue> = [
    [meAtom, AsyncResult.success(admin)],
    ...extra,
  ];
  return render(
    <RegistryProvider initialValues={initialValues}>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
}

describe("LogsTab", () => {
  it("logs tab lists lines newest at the bottom with level and source", async () => {
    logsCalls.length = 0;
    nextPage = {
      lines: [
        line({ id: 1, at: "2026-12-08T10:00:00.000Z", message: "старт" }),
        line({
          id: 2,
          at: "2026-12-08T10:00:05.000Z",
          message: "авария",
          level: "Error",
          source: "steam",
        }),
      ],
      hasOlder: false,
    };
    renderAdmin("/admin?tab=logs");

    expect(await screen.findByText("авария")).toBeTruthy();
    const rows = screen.getAllByText(/старт|авария/);
    expect(rows.map((el) => el.textContent)).toEqual(["старт", "авария"]);
    const errorRow = screen.getByText("авария").closest("div");
    expect(errorRow).not.toBeNull();
    expect(within(errorRow as HTMLElement).getByText("Error")).toBeTruthy();
    expect(within(errorRow as HTMLElement).getByText("steam")).toBeTruthy();
  });

  it("opening from a session link sends sessionId and the session period", async () => {
    logsCalls.length = 0;
    nextPage = { lines: [], hasOlder: false };
    const from = "2026-12-08T09:00:00.000Z";
    const to = "2026-12-08T09:30:00.000Z";
    renderAdmin(`/admin?tab=logs&session=s1&from=${from}&to=${to}`);

    await screen.findByText("Логов за этот период нет");

    expect(logsCalls).toHaveLength(1);
    expect(logsCalls[0]).toMatchObject({ sessionId: "s1", from, to });

    // follow выключен — в адресе есть `to`.
    const follow = screen.getByLabelText("следить") as HTMLInputElement;
    expect(follow.checked).toBe(false);
  });

  it("follow polls with afterId and appends new lines", async () => {
    interface IntervalGlobals {
      setInterval(handler: () => void, timeout?: number): number;
      clearInterval(id?: number): void;
    }
    const globals = globalThis as unknown as IntervalGlobals;
    const realSetInterval = globals.setInterval.bind(globals);
    const realClearInterval = globals.clearInterval.bind(globals);
    const followIntervalId = 777_777;
    let tick: (() => void) | undefined;

    const setIntervalSpy = spyOn(globals, "setInterval").mockImplementation(
      (handler, timeout) => {
        if (timeout === LOGS_FOLLOW_INTERVAL_MS) {
          tick = handler;
          return followIntervalId;
        }
        return realSetInterval(handler, timeout);
      },
    );
    const clearIntervalSpy = spyOn(globals, "clearInterval").mockImplementation(
      (id) => {
        if (id !== followIntervalId) realClearInterval(id);
      },
    );

    try {
      logsCalls.length = 0;
      nextPage = {
        lines: [line({ id: 1, message: "первая" })],
        hasOlder: false,
      };
      renderAdmin("/admin?tab=logs");
      await screen.findByText("первая");
      expect(tick).toBeDefined();

      nextPage = {
        lines: [line({ id: 2, message: "вторая" })],
        hasOlder: false,
      };
      await act(async () => {
        tick?.();
        await Promise.resolve();
      });

      expect(await screen.findByText("вторая")).toBeTruthy();
      expect(screen.getByText("первая")).toBeTruthy();
      const afterIdCalls = logsCalls.filter((q) => q.afterId !== undefined);
      expect(afterIdCalls).toHaveLength(1);
      expect(afterIdCalls[0]?.afterId).toBe(1);
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
    }
  });

  it("empty result shows «Логов за этот период нет»", async () => {
    logsCalls.length = 0;
    nextPage = { lines: [], hasOlder: false };
    renderAdmin("/admin?tab=logs");
    expect(await screen.findByText("Логов за этот период нет")).toBeTruthy();
  });

  it("session row has a «Логи» link to the logs tab", async () => {
    const active = session({ id: "s1", userName: "Вася" });
    renderAdmin("/admin?tab=sessions", [
      [
        adminSessionsAtom(false),
        AsyncResult.success({ active: [active], recent: [] }),
      ],
    ]);

    await screen.findByText("Вася");
    const row = screen.getByText("Вася").closest("tr");
    expect(row).not.toBeNull();
    const link = within(row as HTMLElement).getByRole("link", { name: "Логи" });
    expect(link.getAttribute("href")).toContain("tab=logs");
    expect(link.getAttribute("href")).toContain("session=s1");
  });

  it("applying a second filter before the first resolves shows only the second filter's lines", async () => {
    logsCalls.length = 0;
    manualLogsResponses = true;
    pendingLogsCalls = [];
    try {
      nextPage = { lines: [], hasOlder: false };
      renderAdmin("/admin?tab=logs&worker=initial");

      // Начальная загрузка — отвечаем сразу, чтобы форма фильтров отрисовалась.
      await waitFor(() => expect(pendingLogsCalls).toHaveLength(1));
      await act(async () => {
        pendingLogsCalls[0]?.resolve({ lines: [], hasOlder: false });
        await Promise.resolve();
      });
      await screen.findByText("Логов за этот период нет");
      pendingLogsCalls = [];

      const serverInput = screen.getByLabelText("Сервер") as HTMLInputElement;
      const apply = screen.getByRole("button", { name: "Применить" });

      // Фильтр A.
      fireEvent.change(serverInput, { target: { value: "wA" } });
      fireEvent.click(apply);
      await waitFor(() => expect(pendingLogsCalls).toHaveLength(1));
      const callA = pendingLogsCalls[0];
      expect(callA?.payload.workerId).toBe("wA");

      // Фильтр B применён до ответа на A.
      fireEvent.change(serverInput, { target: { value: "wB" } });
      fireEvent.click(apply);
      await waitFor(() => expect(pendingLogsCalls).toHaveLength(2));
      const callB = pendingLogsCalls[1];
      expect(callB?.payload.workerId).toBe("wB");

      // B отвечает первым...
      await act(async () => {
        callB?.resolve({
          lines: [line({ id: 20, message: "строка B" })],
          hasOlder: false,
        });
        await Promise.resolve();
      });
      expect(await screen.findByText("строка B")).toBeTruthy();

      // ...A отвечает позже — его ответ устарел и не должен ничего перезаписать.
      await act(async () => {
        callA?.resolve({
          lines: [line({ id: 10, message: "строка A" })],
          hasOlder: false,
        });
        await Promise.resolve();
      });

      expect(screen.getByText("строка B")).toBeTruthy();
      expect(screen.queryByText("строка A")).toBeNull();
    } finally {
      manualLogsResponses = false;
      pendingLogsCalls = [];
    }
  });

  it("scrolling the list to the top loads older lines and stops once hasOlder is false", async () => {
    logsCalls.length = 0;
    nextPage = {
      lines: [
        line({ id: 10, at: "2026-12-08T10:00:00.000Z", message: "база" }),
      ],
      hasOlder: true,
    };
    renderAdmin("/admin?tab=logs");
    await screen.findByText("база");

    const list = screen.getByText("база").closest(".overflow-y-auto");
    expect(list).not.toBeNull();

    nextPage = {
      lines: [
        line({ id: 5, at: "2026-12-08T09:59:00.000Z", message: "старая" }),
      ],
      hasOlder: false,
    };
    logsCalls.length = 0;
    await act(async () => {
      fireEvent.scroll(list as HTMLElement);
      await Promise.resolve();
    });

    expect(await screen.findByText("старая")).toBeTruthy();
    const rows = screen.getAllByText(/база|старая/);
    expect(rows.map((el) => el.textContent)).toEqual(["старая", "база"]);

    expect(logsCalls).toHaveLength(1);
    expect(logsCalls[0]?.before).toEqual({
      at: "2026-12-08T10:00:00.000Z",
      id: 10,
    });

    // `hasOlder` теперь false — повторная прокрутка наверх больше не шлёт запрос.
    logsCalls.length = 0;
    await act(async () => {
      fireEvent.scroll(list as HTMLElement);
      await Promise.resolve();
    });
    expect(logsCalls).toHaveLength(0);
  });
});
