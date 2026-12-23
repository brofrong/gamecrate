// Вход — по HTTP (`POST /api/share/<код>/join` ставит cookie `cg_guest`), стрим — по потоку
// `share.watchGuest`. RPC основного сокета подменяется через `mockRpc` (его читает корневой
// `QueueWatcher`). `src/features/guest/GuestApi.ts` — свой сокет гостя: подмена считает чтения
// атома, так проверяется, что сокет открывается только после входа, уже с cookie.
// HTTP — подменённый `fetch`.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
  mock,
  spyOn,
} from "bun:test";
import type { ShareGuestView } from "@cg/rpc";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import { Cause, Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import * as selkiesBridge from "../../../src/features/session/selkiesBridge";
import { mockRpc } from "../../moduleStubs";
import { setDevice } from "../gamepad/helpers";

const code = "k3f9qa";
const sessionId = "0b5c1a52-7f4e-4f1e-9a43-3c1d2e5f6a7b";

type Watch = AsyncResult.AsyncResult<ShareGuestView, { readonly _tag: string }>;

/** Значение потока `share.watchGuest`; пишет тест (`push`). */
const watchSource = Atom.make<Watch>(AsyncResult.initial()).pipe(
  Atom.keepAlive,
);
/** Сколько раз читали атом гостевого клиента (0 — гостевой сокет не открывался). */
let guestApiReads = 0;
const guestWatchAtom = Atom.make((get) => {
  guestApiReads += 1;
  return get(watchSource);
});

let heartbeats: Array<{ readonly inputAgeMs: number }> = [];
const guestHeartbeatAtom = Atom.fn(
  (arg: { readonly payload: { readonly inputAgeMs: number } }) => {
    heartbeats.push(arg.payload);
    return Effect.succeed(undefined);
  },
);

mockRpc(() => ({
  meAtom: Atom.make(
    AsyncResult.failure(Cause.fail({ _tag: "Unauthorized" as const })),
  ),
}));

mock.module("../../../src/features/guest/GuestApi", () => ({
  GuestApi: class {},
  guestWatchAtom,
  guestHeartbeatAtom,
}));

const { rootRoute } = await import("../../../src/routes/__root");
const { guestRoute } = await import("../../../src/routes/w.$code");

type Answer = { readonly status: number; readonly body: unknown };
let infoAnswer: Answer;
let joinAnswer: Answer;
let requests: Array<{ url: string; method: string; body: unknown }> = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  requests.push({
    url,
    method,
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
  });
  const answer = url.endsWith("/join") ? joinAnswer : infoAnswer;
  return new Response(JSON.stringify(answer.body), {
    status: answer.status,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

afterAll(() => {
  globalThis.fetch = realFetch;
});

const game = { title: "Megabonk", cover: "/covers/3405340.jpg" };

const info = (patch: Record<string, unknown> = {}): Answer => ({
  status: 200,
  body: { state: "ok", game, joined: false, ...patch },
});

const view = (patch: Partial<ShareGuestView> = {}): ShareGuestView => ({
  sessionId,
  sessionState: "playing",
  streamReady: true,
  linkActive: true,
  name: "Вася",
  slot: null,
  keyboard: false,
  mouse: false,
  kicked: false,
  streamToken: "gtok",
  ...patch,
});

const api: { push?: (v: Watch) => void } = {};
function Capture() {
  api.push = useAtomSet(watchSource);
  return null;
}

/** Даём отработать промисам (fetch, загрузка маршрута) при подменённых таймерах. */
const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const renderAt = async (path = `/w/${code}`) => {
  const router = createRouter({
    routeTree: rootRoute.addChildren([guestRoute]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const result = render(
    <RegistryProvider>
      <Capture />
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
  await flush();
  return { ...result, router };
};

const push = (v: ShareGuestView) =>
  act(() => api.push?.(AsyncResult.success(v)));

const frame = () => document.querySelector("iframe") as HTMLIFrameElement;

/** Войти по форме: имя → «Смотреть». */
const join = async (name = "Вася") => {
  fireEvent.change(screen.getByRole("textbox", { name: "Ваше имя" }), {
    target: { value: name },
  });
  fireEvent.click(screen.getByRole("button", { name: "Смотреть" }));
  await flush();
};

/** Уже вошедший гость (cookie жива) со стримом `v`. */
const renderJoined = async (v: ShareGuestView = view()) => {
  infoAnswer = info({ joined: true });
  const result = await renderAt();
  push(v);
  return result;
};

beforeEach(() => {
  infoAnswer = info();
  joinAnswer = { status: 200, body: { sessionId } };
  requests = [];
  heartbeats = [];
  guestApiReads = 0;
  jest.useFakeTimers();
});

afterEach(() => {
  act(() => api.push?.(AsyncResult.initial()));
  // Bun 1.4.5 (CI): фейковый таймер с нулевой задержкой, оставшийся к `useRealTimers()`,
  // ломает настоящий `setTimeout(fn, 0)` до конца прогона — тосты sonner и `waitFor`
  // в следующих файлах зависают. Поэтому очередь сначала вычерпывается.
  act(() => jest.runOnlyPendingTimers());
  jest.useRealTimers();
});

describe("страница гостя /w/$code: вход", () => {
  it("форма: обложка, «Вас пригласили в игру Megabonk», поле «Ваше имя», «Смотреть», подпись", async () => {
    await renderAt();
    expect(requests[0]).toMatchObject({
      url: `/api/share/${code}`,
      method: "GET",
    });
    expect(screen.getByText("Вас пригласили в игру Megabonk")).toBeTruthy();
    expect(
      (screen.getByRole("img", { name: "Megabonk" }) as HTMLImageElement).src,
    ).toEndWith(game.cover);
    expect(screen.getByRole("textbox", { name: "Ваше имя" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Смотреть" })).toBeTruthy();
    expect(
      screen.getByText(
        "Без регистрации. Играть дадут, если владелец выдаст геймпад или клавиатуру",
      ),
    ).toBeTruthy();
  });

  it("«Смотреть» → POST /api/share/<код>/join {name}, затем iframe /stream/<id>/?token=<t>#shared без selkiesBridge", async () => {
    const bridge = spyOn(selkiesBridge, "createSelkiesBridge");
    await renderAt();
    await join("Вася");
    expect(requests[1]).toEqual({
      url: `/api/share/${code}/join`,
      method: "POST",
      body: { name: "Вася" },
    });
    push(view());
    expect(screen.queryByRole("button", { name: "Смотреть" })).toBeNull();
    expect(frame().getAttribute("src")).toBe(
      `/stream/${sessionId}/?token=gtok#shared`,
    );
    expect(bridge).not.toHaveBeenCalled();
    bridge.mockRestore();
  });

  it("GuestApi создаётся только после успешного join", async () => {
    await renderAt();
    expect(screen.getByRole("button", { name: "Смотреть" })).toBeTruthy();
    expect(guestApiReads).toBe(0);
    joinAnswer = { status: 409, body: { state: "revoked" } };
    await join();
    expect(guestApiReads).toBe(0);
  });

  it("GuestApi подключается после успешного join", async () => {
    await renderAt();
    await join();
    expect(guestApiReads).toBeGreaterThan(0);
  });

  it("joined = true — без формы, сразу поток гостя", async () => {
    infoAnswer = info({ joined: true });
    await renderAt();
    expect(screen.queryByRole("button", { name: "Смотреть" })).toBeNull();
    expect(guestApiReads).toBeGreaterThan(0);
    push(view());
    expect(frame()).toBeTruthy();
  });

  it("ownerSessionId — переход на /session/<id>", async () => {
    infoAnswer = info({ ownerSessionId: sessionId });
    const { router } = await renderAt();
    expect(router.state.location.pathname).toBe(`/session/${sessionId}`);
    expect(guestApiReads).toBe(0);
  });

  it("/w/$code открывается без входа на сайт", async () => {
    const { router } = await renderAt();
    expect(router.state.location.pathname).toBe(`/w/${code}`);
    expect(screen.getByRole("button", { name: "Смотреть" })).toBeTruthy();
  });

  for (const [state, text] of [
    ["revoked", "Ссылка больше не действует"],
    ["ended", "Сессия завершена"],
    ["kicked", "Владелец отключил вас от сессии"],
  ] as const) {
    it(`GET: ${state} — «${text}» и ссылка на лендинг витрины`, async () => {
      infoAnswer = info({ state, joined: state === "kicked" });
      await renderAt();
      expect(screen.getByText(text)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Смотреть" })).toBeNull();
      expect(screen.getByRole("link").getAttribute("href")).toBe("/");
      expect(guestApiReads).toBe(0);
    });
  }

  it("join: 403 kicked — «Владелец отключил вас от сессии»", async () => {
    joinAnswer = { status: 403, body: { state: "kicked" } };
    await renderAt();
    await join();
    expect(screen.getByText("Владелец отключил вас от сессии")).toBeTruthy();
  });

  it("join: 429 busy — «Слишком много входов с вашего адреса — попробуйте через несколько минут»", async () => {
    joinAnswer = { status: 429, body: { state: "busy" } };
    await renderAt();
    await join();
    expect(
      screen.getByText(
        "Слишком много входов с вашего адреса — попробуйте через несколько минут",
      ),
    ).toBeTruthy();
  });
});

describe("страница гостя: поток share.watchGuest", () => {
  it("kicked → «Владелец отключил вас от сессии»", async () => {
    await renderJoined(view({ kicked: true, streamToken: null }));
    expect(screen.getByText("Владелец отключил вас от сессии")).toBeTruthy();
    expect(frame()).toBeNull();
    expect(screen.getByRole("link").getAttribute("href")).toBe("/");
  });

  it("linkActive false → «Ссылка больше не действует»", async () => {
    await renderJoined(view({ linkActive: false, streamToken: null }));
    expect(screen.getByText("Ссылка больше не действует")).toBeTruthy();
    expect(frame()).toBeNull();
  });

  it("сессия кончилась → «Сессия завершена»", async () => {
    await renderJoined(view({ sessionState: "ended", streamToken: null }));
    expect(screen.getByText("Сессия завершена")).toBeTruthy();
  });

  it("стрим не готов → «Игра ещё запускается…»", async () => {
    await renderJoined(
      view({ sessionState: "starting", streamReady: false, streamToken: null }),
    );
    expect(screen.getByText("Игра ещё запускается…")).toBeTruthy();
    expect(frame()).toBeNull();
  });

  for (const sessionState of ["disconnected", "idle_warning"] as const) {
    it(`${sessionState} — стрим остаётся, плашка «Владелец отошёл — сессия может завершиться»`, async () => {
      await renderJoined(view({ sessionState }));
      expect(frame()).toBeTruthy();
      expect(
        screen.getByText("Владелец отошёл — сессия может завершиться"),
      ).toBeTruthy();
    });
  }

  it("владелец на месте — без плашки «Владелец отошёл»", async () => {
    await renderJoined(view());
    expect(
      screen.queryByText("Владелец отошёл — сессия может завершиться"),
    ).toBeNull();
  });
});

describe("страница гостя: плашка над стримом", () => {
  it("«Вы смотрите · Вася»; гаснет через 4 с без движения мыши, движение — снова видна", async () => {
    await renderJoined(view());
    expect(screen.getByText("Вы смотрите · Вася")).toBeTruthy();
    act(() => jest.advanceTimersByTime(3_900));
    expect(screen.getByText("Вы смотрите · Вася")).toBeTruthy();
    act(() => jest.advanceTimersByTime(200));
    expect(screen.queryByText("Вы смотрите · Вася")).toBeNull();
    fireEvent.pointerMove(document);
    expect(screen.getByText("Вы смотрите · Вася")).toBeTruthy();
    act(() => jest.advanceTimersByTime(4_100));
    expect(screen.queryByText("Вы смотрите · Вася")).toBeNull();
  });

  it("захваченная мышь (pointer lock) — pointermove плашку не показывает, ни в странице, ни в iframe", async () => {
    await renderJoined(view({ mouse: true }));
    const label = "У вас клавиатура и мышь — кликните по игре";
    // Документ iframe: happy-dom страницы iframe не грузит — подменяем contentDocument
    // (плашке нужны только подписка на события и `pointerLockElement`).
    const frameDoc = Object.assign(new EventTarget(), {
      pointerLockElement: null as Element | null,
    });
    Object.defineProperty(frame(), "contentDocument", {
      configurable: true,
      get: () => frameDoc,
    });
    fireEvent.load(frame());
    act(() => jest.advanceTimersByTime(4_100));
    expect(screen.queryByText(label)).toBeNull();

    const moveInFrame = () =>
      act(() => {
        frameDoc.dispatchEvent(new Event("pointermove"));
      });
    const lockPage = (element: Element | null) =>
      Object.defineProperty(document, "pointerLockElement", {
        configurable: true,
        get: () => element,
      });
    try {
      frameDoc.pointerLockElement = document.body;
      moveInFrame();
      expect(screen.queryByText(label)).toBeNull();
      frameDoc.pointerLockElement = null;
      lockPage(frame());
      fireEvent.pointerMove(document);
      moveInFrame();
      expect(screen.queryByText(label)).toBeNull();
      lockPage(null);
      // Мышь отпустили — движение снова показывает плашку.
      moveInFrame();
      expect(screen.getByText(label)).toBeTruthy();
    } finally {
      delete (document as unknown as Record<string, unknown>)[
        "pointerLockElement"
      ];
    }
  });

  it("место 2 — «Вы игрок 2 — нажмите любую кнопку геймпада»", async () => {
    await renderJoined(view({ slot: 2 }));
    expect(
      screen.getByText("Вы игрок 2 — нажмите любую кнопку геймпада"),
    ).toBeTruthy();
  });

  it("место геймпада + клавиатура — видны и геймпад, и клавиатура (F5: гость видит все свои права, не только геймпад)", async () => {
    await renderJoined(view({ slot: 2, keyboard: true }));
    const label = screen.getByText(
      "Вы игрок 2 — нажмите любую кнопку геймпада · у вас ещё клавиатура",
    );
    const bar = label.parentElement!;
    expect(bar.querySelector(".lucide-gamepad-2")).not.toBeNull();
    expect(bar.querySelector(".lucide-keyboard")).not.toBeNull();
    expect(bar.querySelector(".lucide-mouse")).toBeNull();
  });

  it("место геймпада + клавиатура и мышь — геймпад, клавиатура и мышь все видны", async () => {
    await renderJoined(view({ slot: 2, keyboard: true, mouse: true }));
    const label = screen.getByText(
      "Вы игрок 2 — нажмите любую кнопку геймпада · у вас ещё клавиатура и мышь",
    );
    const bar = label.parentElement!;
    expect(bar.querySelector(".lucide-gamepad-2")).not.toBeNull();
    expect(bar.querySelector(".lucide-keyboard")).not.toBeNull();
    expect(bar.querySelector(".lucide-mouse")).not.toBeNull();
  });

  it("мышь (и клавиатура ей подразумевается) — «У вас клавиатура и мышь — кликните по игре», iframe с #shared", async () => {
    await renderJoined(view({ mouse: true }));
    expect(
      screen.getByText("У вас клавиатура и мышь — кликните по игре"),
    ).toBeTruthy();
    expect(frame().getAttribute("src")).toBe(
      `/stream/${sessionId}/?token=gtok#shared`,
    );
  });

  it("только клавиатура — «У вас клавиатура — кликните по игре» и подсказка про общую клавиатуру", async () => {
    await renderJoined(view({ keyboard: true }));
    expect(
      screen.getByText("У вас клавиатура — кликните по игре"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Клавиатура общая: договоритесь, кто на каких клавишах — например, WASD и стрелки.",
      ),
    ).toBeTruthy();
  });

  it("мышь — без подсказки про общую клавиатуру (она держит мышь одна)", async () => {
    await renderJoined(view({ mouse: true }));
    expect(
      screen.queryByText(
        "Клавиатура общая: договоритесь, кто на каких клавишах — например, WASD и стрелки.",
      ),
    ).toBeNull();
  });

  it("дали клавиатуру на лету (false→true) — плашка прав показывается снова", async () => {
    await renderJoined(view());
    act(() => jest.advanceTimersByTime(4_100));
    expect(screen.queryByText("Вы смотрите · Вася")).toBeNull();
    push(view({ keyboard: true }));
    expect(
      screen.getByText("У вас клавиатура — кликните по игре"),
    ).toBeTruthy();
  });

  it("была клавиатура и мышь, забрали только мышь — плашка показывается снова с «У вас клавиатура — кликните по игре» (не `keyboard || mouse`, а поля раздельно)", async () => {
    await renderJoined(view({ keyboard: true, mouse: true }));
    act(() => jest.advanceTimersByTime(4_100));
    expect(
      screen.queryByText("У вас клавиатура и мышь — кликните по игре"),
    ).toBeNull();
    push(view({ keyboard: true, mouse: false }));
    expect(
      screen.getByText("У вас клавиатура — кликните по игре"),
    ).toBeTruthy();
  });

  it("была только клавиатура, добавили мышь — плашка показывается снова с «У вас клавиатура и мышь — кликните по игре»", async () => {
    await renderJoined(view({ keyboard: true }));
    act(() => jest.advanceTimersByTime(4_100));
    expect(
      screen.queryByText("У вас клавиатура — кликните по игре"),
    ).toBeNull();
    push(view({ keyboard: true, mouse: true }));
    expect(
      screen.getByText("У вас клавиатура и мышь — кликните по игре"),
    ).toBeTruthy();
  });

  it("выдали место — «Вам дали геймпад: вы игрок 2» на 4 с; src с #player2 — новый iframe, а не смена якоря", async () => {
    await renderJoined(view());
    act(() => jest.advanceTimersByTime(5_000));
    const before = frame();
    expect(before.getAttribute("src")).toBe(
      `/stream/${sessionId}/?token=gtok#shared`,
    );
    push(view({ slot: 2 }));
    expect(screen.getByText("Вам дали геймпад: вы игрок 2")).toBeTruthy();
    const after = frame();
    expect(after.getAttribute("src")).toBe(
      `/stream/${sessionId}/?token=gtok#player2`,
    );
    expect(after).not.toBe(before);
    expect(before.isConnected).toBe(false);
    act(() => jest.advanceTimersByTime(4_100));
    expect(screen.queryByText("Вам дали геймпад: вы игрок 2")).toBeNull();

    // Место забрали — снова #shared, тоже новым iframe.
    push(view({ slot: null }));
    expect(frame()).not.toBe(after);
    expect(frame().getAttribute("src")).toBe(
      `/stream/${sessionId}/?token=gtok#shared`,
    );
  });

  it("«На весь экран» → requestFullscreen", async () => {
    const requestFullscreen = mock(() => Promise.resolve());
    const original = HTMLElement.prototype.requestFullscreen;
    HTMLElement.prototype.requestFullscreen = requestFullscreen;
    try {
      await renderJoined(view());
      fireEvent.click(screen.getByRole("button", { name: "На весь экран" }));
      expect(requestFullscreen).toHaveBeenCalledTimes(1);
    } finally {
      HTMLElement.prototype.requestFullscreen = original;
    }
  });

  it("«Выйти» → лендинг витрины", async () => {
    const { router } = await renderJoined(view());
    fireEvent.click(screen.getByRole("button", { name: "Выйти" }));
    await flush();
    expect(router.state.location.pathname).toBe("/");
  });
});

describe("страница гостя: heartbeat и повтор стрима", () => {
  it("heartbeat раз в 5 с с inputAgeMs; после «Выйти» не шлётся", async () => {
    await renderJoined(view());
    expect(heartbeats.length).toBe(1);
    expect(heartbeats[0]?.inputAgeMs).toBeGreaterThanOrEqual(0);
    act(() => jest.advanceTimersByTime(5_000));
    expect(heartbeats.length).toBe(2);
    act(() => jest.advanceTimersByTime(5_000));
    expect(heartbeats.length).toBe(3);
    // Плашка с «Выйти» погасла — движение мыши возвращает её.
    fireEvent.pointerMove(document);
    fireEvent.click(screen.getByRole("button", { name: "Выйти" }));
    await flush();
    act(() => jest.advanceTimersByTime(15_000));
    expect(heartbeats.length).toBe(3);
  });

  it("выгнали — heartbeat больше не шлётся", async () => {
    await renderJoined(view());
    expect(heartbeats.length).toBe(1);
    push(view({ kicked: true, streamToken: null }));
    act(() => jest.advanceTimersByTime(15_000));
    expect(heartbeats.length).toBe(1);
  });

  it("повтор iframe после 5xx сохраняет ?token= и #shared", async () => {
    await renderJoined(view());
    const f = frame();
    const src = `/stream/${sessionId}/?token=gtok#shared`;
    Object.defineProperty(f, "contentWindow", {
      configurable: true,
      value: Object.assign(new EventTarget(), {
        focus: () => {},
        performance: { getEntriesByType: () => [{ responseStatus: 502 }] },
        location: {
          reload: () => {
            throw new Error("blocked");
          },
        },
      }),
    });
    fireEvent.load(f);
    act(() => jest.advanceTimersByTime(3_000));
    expect(f.getAttribute("src")).toBe("about:blank");
    fireEvent.load(f);
    expect(f.getAttribute("src")).toBe(src);
  });
});

describe("страница гостя /w/$code: экранный геймпад", () => {
  const labels = () =>
    screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));

  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(document, "fullscreenEnabled", {
      configurable: true,
      value: true,
    });
  });
  afterEach(() => {
    localStorage.clear();
    Reflect.deleteProperty(document, "fullscreenEnabled");
  });

  it("место и сенсорный экран — геймпад и ряд значков; плашка гаснет, касания её не возвращают", async () => {
    setDevice("phone");
    await renderJoined(view({ slot: 2 }));
    expect(screen.getByLabelText("Левый стик")).toBeTruthy();
    expect(labels()).toEqual([
      "Скрыть геймпад",
      "Настроить кнопки",
      "На весь экран",
      "Выйти",
    ]);
    const text = "Вы игрок 2 — играйте кнопками на экране";
    expect(screen.getByText(text)).toBeTruthy();
    act(() => jest.advanceTimersByTime(4_000));
    expect(screen.queryByText(text)).toBeNull();
    fireEvent.pointerMove(document.body);
    expect(screen.queryByText(text)).toBeNull();
    expect(screen.getByRole("button", { name: "Выйти" })).toBeTruthy();
  });

  it("настройка: без выбора игры; скрыли без права на мышь — «Экранный геймпад скрыт»", async () => {
    setDevice("phone");
    await renderJoined(view({ slot: 2 }));
    fireEvent.click(screen.getByRole("button", { name: "Настроить кнопки" }));
    expect(screen.getByRole("button", { name: "Сбросить" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Эта игра" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Выйти" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));
    fireEvent.click(screen.getByRole("button", { name: "Скрыть геймпад" }));
    expect(screen.getByText("Экранный геймпад скрыт")).toBeTruthy();
  });

  it("кнопку геймпада Selkies прячем стилем в iframe", async () => {
    setDevice("phone");
    await renderJoined(view({ slot: 2 }));
    const doc = document.implementation.createHTMLDocument("Selkies");
    Object.defineProperty(frame(), "contentDocument", {
      configurable: true,
      value: doc,
    });
    fireEvent.load(frame());
    expect(doc.head.textContent).toContain(".player-gamepad-button");
  });

  it("без места — прежняя плашка; место отозвали — геймпада и ряда нет", async () => {
    setDevice("phone");
    await renderJoined(view({ slot: 2 }));
    push(view({ slot: null }));
    expect(screen.queryByLabelText("Левый стик")).toBeNull();
    expect(screen.queryByRole("button", { name: "Скрыть геймпад" })).toBeNull();
    expect(screen.getByText("Вы смотрите · Вася")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Выйти" })).toBeTruthy();
  });

  it("ноутбук с сенсорным экраном: геймпад скрыт — зовём взять обычный", async () => {
    setDevice("touchLaptop");
    await renderJoined(view({ slot: 2 }));
    expect(
      screen.getByText("Вы игрок 2 — нажмите любую кнопку геймпада"),
    ).toBeTruthy();
  });

  it("компьютер с местом — без экранного геймпада", async () => {
    setDevice("desktop");
    await renderJoined(view({ slot: 2 }));
    expect(screen.queryByLabelText("Левый стик")).toBeNull();
    expect(
      screen.getByText("Вы игрок 2 — нажмите любую кнопку геймпада"),
    ).toBeTruthy();
  });
});
