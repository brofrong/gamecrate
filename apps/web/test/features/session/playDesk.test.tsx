// Экран игры с панелями: когда они есть, что на них и куда уходит фокус.
import { beforeEach, describe, expect, it, mock } from "bun:test";
import {
  defaultStreamSettings,
  type SessionView,
  type ShareOwnerView,
  type StreamSettings,
} from "@cg/rpc";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { DESK_QUERY } from "../../../src/features/session/desk/useDesk";
import { Player } from "../../../src/features/session/Player";
import type { ShareController } from "../../../src/features/share/useShare";

const noop = () => {};

const view = (patch: Partial<SessionView> = {}): SessionView => ({
  id: "0b5c1a52-7f4e-4f1e-9a43-3c1d2e5f6a7b",
  appId: 620,
  gameName: "Portal 2",
  state: "playing",
  streamReady: true,
  failReason: null,
  idleDeadline: null,
  installPercent: null,
  stage: null,
  installStage: null,
  hadInstall: false,
  timing: null,
  playedSeconds: 5047,
  previousPlayedAt: null,
  createdAt: "2026-10-17T10:00:00.000Z",
  queue: null,
  limit: null,
  stopRequested: false,
  installExpected: false,
  streamToken: null,
  steamDialog: null,
  ...patch,
});

const bridge = {
  attach: noop,
  update: noop,
  setStatsOpen: noop,
  frameWindow: () => null,
  detach: noop,
};

const guests: ShareOwnerView["guests"] = [
  {
    id: "m",
    name: "Миша",
    online: true,
    slot: 2,
    keyboard: false,
    mouse: false,
  },
  {
    id: "l",
    name: "Лена",
    online: true,
    slot: null,
    keyboard: false,
    mouse: false,
  },
];

const shareWith = (patch: Partial<ShareOwnerView> = {}) => ({
  view: {
    canShare: true,
    unavailable: null,
    keyboardShare: "ok",
    code: "abc234",
    guests,
    pending: false,
    ...patch,
  } satisfies ShareOwnerView,
  create: mock(async () => "abc234"),
  setGuest: mock(noop as ShareController["setGuest"]),
  kick: mock(noop as ShareController["kick"]),
  takeBack: mock(noop),
});

const windowsList = [
  { id: "1", title: "Portal 2", active: true },
  { id: "2", title: "Steam", active: false },
];
const windowsWith = () => ({
  list: mock(async () => windowsList),
  focus: mock(async (_id: string) => windowsList),
});

const open = async (
  props: {
    view?: SessionView;
    settings?: Partial<StreamSettings>;
    share?: ShareController;
    earlierTodaySeconds?: number;
  } = {},
) => {
  const update = mock((_patch: Partial<StreamSettings>) => {});
  const onExit = mock(noop);
  const windows = windowsWith();
  const result = render(
    <Player
      view={props.view ?? view()}
      onExit={onExit}
      onHere={noop}
      onLibrary={noop}
      onPlayAgain={noop}
      streamSettings={{
        settings: { ...defaultStreamSettings, ...props.settings },
        loaded: true,
        update,
      }}
      bridge={bridge}
      windows={windows}
      share={props.share ?? shareWith()}
      earlierTodaySeconds={props.earlierTodaySeconds ?? 0}
    />,
  );
  await act(async () => {});
  const frame = result.container.querySelector("iframe") as HTMLIFrameElement;
  const focus = mock(noop);
  frame.focus = focus;
  return { ...result, update, onExit, windows, frame, focus };
};

const media = (matching: string) => {
  window.matchMedia = ((query: string) =>
    ({
      matches: query === matching,
      addEventListener: noop,
      removeEventListener: noop,
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
};

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const desk = () => screen.queryByTestId("desk-game");
/** `detail: 1` — клик мышью, а не с клавиатуры. */
const click = async (element: Element) => {
  fireEvent.click(element, { detail: 1 });
  await act(async () => {});
};

beforeEach(() => media(DESK_QUERY));

describe("экран игры с панелями", () => {
  it("панели вместо кнопок поверх игры; окна видны сразу, настройки спрятаны", async () => {
    await open();
    expect(desk()).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Меню" })).toBeNull();
    expect(
      screen.getAllByRole("button", { name: "На весь экран" }),
    ).toHaveLength(1);
    expect(button("Steam")).toBeTruthy();
    expect(screen.queryByText("Качество")).toBeNull();
    expect(screen.getByTitle("Игровое время").textContent).toBe("1:24:07");
  });

  it("окно маленькое или идёт загрузка — панелей нет", async () => {
    media("");
    const small = await open();
    expect(desk()).toBeNull();
    expect(button("Меню")).toBeTruthy();
    small.unmount();

    media(DESK_QUERY);
    await open({ view: view({ state: "starting", stage: "login" }) });
    expect(desk()).toBeNull();
  });

  it("полный экран прячет панели, iframe остаётся тем же", async () => {
    const { container, frame } = await open();
    let element: Element | null = container.querySelector("main");
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => element,
    });
    try {
      act(() => void document.dispatchEvent(new Event("fullscreenchange")));
      expect(desk()).toBeNull();
      element = null;
      act(() => void document.dispatchEvent(new Event("fullscreenchange")));
      expect(desk()).not.toBeNull();
      expect(container.querySelector("iframe")).toBe(frame);
    } finally {
      Reflect.deleteProperty(document, "fullscreenElement");
    }
  });

  it("плитки меняют настройки; «Качество» раскрывается и закрывается", async () => {
    const { update } = await open({ settings: { debug: "short" } });
    await click(button("Настройки"));
    await click(button(/Захват мыши/));
    expect(update).toHaveBeenLastCalledWith({ windowMouseCapture: false });
    await click(button(/Графики/));
    expect(update).toHaveBeenLastCalledWith({ debug: "detailed" });
    await click(button(/Качество/));
    fireEvent.click(screen.getByRole("switch"));
    expect(update).toHaveBeenLastCalledWith({ quality: "manual" });
    await click(button("Качество"));
    expect(button(/Раскладка/)).toBeTruthy();
    await click(button("Настройки"));
    expect(screen.queryByRole("button", { name: /Раскладка/ })).toBeNull();
  });

  it("клик мышью по панели возвращает фокус игре, клавиатурой — нет", async () => {
    const { focus, windows } = await open();
    await click(button("Steam"));
    expect(windows.focus).toHaveBeenCalledWith("2");
    expect(focus).toHaveBeenCalledTimes(1);
    fireEvent.click(button("Настройки"), { detail: 0 });
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("«сегодня» — только если в игру сегодня уже играли", async () => {
    const first = await open();
    expect(screen.queryByText(/сегодня/)).toBeNull();
    first.unmount();
    await open({ earlierTodaySeconds: 46 * 60 });
    expect(screen.getByText(/сегодня/).textContent).toBe("сегодня 2 ч 10 м");
  });

  it("гости с ролями; права и отключение — по клику на гостя", async () => {
    const share = shareWith();
    await open({ share });
    const people = within(screen.getByRole("list", { name: "Кто в игре" }));
    expect(people.getByText("игрок 1")).toBeTruthy();
    expect(people.getByText("игрок 2")).toBeTruthy();
    await click(people.getByRole("button", { name: /Лена/ }));
    await click(button("Клавиатура"));
    expect(share.setGuest).toHaveBeenLastCalledWith("l", false, true, false);
    // Уже «только смотреть» — повторный клик прав не шлёт.
    await click(button("Только смотреть"));
    expect(share.setGuest).toHaveBeenCalledTimes(1);
    await click(button("Отключить"));
    expect(share.kick).toHaveBeenCalledWith("l");
  });

  it("фокус уходит игре только после копирования ссылки", async () => {
    const writeText = mock(async (_text: string) => {});
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      const { focus } = await open();
      fireEvent.click(button("Позвать друга"), { detail: 1 });
      expect(focus).not.toHaveBeenCalled();
      await act(async () => {});
      expect(writeText.mock.calls[0]?.[0]).toEndWith("/w/abc234");
      expect(focus).toHaveBeenCalledTimes(1);
      expect(button("Ссылка скопирована")).toBeTruthy();
    } finally {
      if (clipboard === undefined)
        Reflect.deleteProperty(navigator, "clipboard");
      else Object.defineProperty(navigator, "clipboard", clipboard);
    }
  });

  it("«Позвать друга» недоступно в старой сессии", async () => {
    await open({
      share: shareWith({
        canShare: false,
        unavailable: "old_session",
        guests: [],
      }),
    });
    expect((button("Позвать друга") as HTMLButtonElement).disabled).toBe(true);
  });

  it("«Закончить» спрашивает подтверждение", async () => {
    const { onExit } = await open();
    await click(button("Закончить"));
    expect(onExit).not.toHaveBeenCalled();
    await click(button("Закончить игру"));
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
