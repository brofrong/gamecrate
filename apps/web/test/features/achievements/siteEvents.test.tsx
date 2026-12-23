// Пасхалки сайта: что именно уходит на сервер и когда выезжает плашка.
import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { RegistryProvider } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { toast } from "sonner";
import { mockRpc } from "../../moduleStubs";

const events: Array<string> = [];
let answer: Effect.Effect<number, { readonly _tag: string }> =
  Effect.succeed(0);

mockRpc(() => ({
  siteEventAtom: Atom.fn((arg: { payload: { what: string } }) => {
    events.push(arg.payload.what);
    return answer;
  }),
}));

const { KonamiCode, useKnock, useSiteEvent } =
  await import("../../../src/features/achievements");
const { Toaster } = await import("../../../src/shared/ui/sonner");

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  cleanup();
  setSystemTime();
  events.length = 0;
  answer = Effect.succeed(0);
});

const open = async (path: string, element: React.ReactNode) => {
  const root = createRootRoute({
    component: () => (
      <>
        {element}
        <input aria-label="поле" />
        <div
          aria-label="правка"
          contentEditable
          suppressContentEditableWarning
        />
        <Outlet />
        <Toaster />
        <p>готово</p>
      </>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "$" }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <RegistryProvider>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
  await screen.findByText("готово");
  return router;
};

const CODE = [
  "ArrowUp",
  "ArrowUp",
  "ArrowDown",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowLeft",
  "ArrowRight",
  "KeyB",
  "KeyA",
];

const type = (
  codes: ReadonlyArray<string>,
  target: Element = document.body,
) => {
  for (const code of codes) fireEvent.keyDown(target, { code, key: "и" });
};

describe("код Konami", () => {
  it("срабатывает на любой раскладке", async () => {
    await open("/app", <KonamiCode />);
    type(CODE);
    await waitFor(() => expect(events).toEqual(["konami"]));
  });

  it("лишняя клавиша сбивает, лишняя стрелка в начале — нет", async () => {
    await open("/app", <KonamiCode />);
    type([...CODE.slice(0, 5), "KeyX", ...CODE.slice(5)]);
    expect(events).toEqual([]);
    type(["ArrowUp", ...CODE]);
    await waitFor(() => expect(events).toEqual(["konami"]));
  });

  it("молчит в поле ввода", async () => {
    await open("/app", <KonamiCode />);
    type(CODE, screen.getByLabelText("поле"));
    type(CODE, screen.getByLabelText("правка"));
    expect(events).toEqual([]);
  });

  it("молчит в игре: своей и чужой", async () => {
    for (const path of ["/session/abc", "/w/abc123"]) {
      await open(path, <KonamiCode />);
      type(CODE);
      expect(events).toEqual([]);
      cleanup();
    }
  });
});

describe("стук по знаку", () => {
  function Mark({ onDone }: { onDone: () => void }) {
    return <button onClick={useKnock(onDone)}>знак</button>;
  }
  const knock = (times: number, gap: number) => {
    for (let i = 0; i < times; i++) {
      setSystemTime(new Date(Date.now() + gap));
      fireEvent.click(screen.getByRole("button"));
    }
  };

  it("десять раз подряд", () => {
    let done = 0;
    render(<Mark onDone={() => done++} />);
    knock(9, 1_900);
    expect(done).toBe(0);
    knock(1, 1_900);
    expect(done).toBe(1);
    knock(9, 100);
    expect(done).toBe(1);
  });

  it("пауза в две секунды начинает счёт заново", () => {
    let done = 0;
    render(<Mark onDone={() => done++} />);
    knock(9, 100);
    knock(1, 2_000);
    expect(done).toBe(0);
    knock(9, 100);
    expect(done).toBe(1);
  });
});

describe("плашка на сайте", () => {
  function Find() {
    const found = useSiteEvent();
    return <button onClick={() => void found("lost")}>нашёл</button>;
  }
  const find = async (reply: typeof answer) => {
    answer = reply;
    const router = await open("/app", <Find />);
    fireEvent.click(screen.getByRole("button", { name: "нашёл" }));
    await waitFor(() => expect(events).toEqual(["lost"]));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    return router;
  };

  it("новая ачивка — плашка, «Открыть» ведёт в раздел", async () => {
    const router = await find(Effect.succeed(1));
    expect(await screen.findByText("Новая ачивка")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Открыть" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/app/achievements"),
    );
  });

  it("две сразу — с числом", async () => {
    await find(Effect.succeed(2));
    expect(await screen.findByText("Новые ачивки: 2")).toBeTruthy();
  });

  it("в игре молчит: там своя плашка", async () => {
    function Quiet() {
      const found = useSiteEvent({ quiet: true });
      return <button onClick={() => void found("tour")}>прошёл</button>;
    }
    answer = Effect.succeed(1);
    await open("/session/abc", <Quiet />);
    fireEvent.click(screen.getByRole("button", { name: "прошёл" }));
    await waitFor(() => expect(events).toEqual(["tour"]));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByText(/ачивк/i)).toBeNull();
  });

  it("уже была или нет входа — тишина", async () => {
    await find(Effect.succeed(0));
    expect(screen.queryByText(/ачивк/i)).toBeNull();
    cleanup();
    events.length = 0;
    await find(Effect.fail({ _tag: "Unauthorized" }));
    expect(screen.queryByText(/ачивк/i)).toBeNull();
  });
});
