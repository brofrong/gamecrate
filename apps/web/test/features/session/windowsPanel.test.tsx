import { afterEach, describe, expect, it, jest, mock } from "bun:test";
import type { SessionWindow } from "@cg/rpc";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { WindowsController } from "../../../src/features/session/useSessionWindows";
import { WindowsPanel } from "../../../src/features/session/WindowsPanel";

const game = { id: "1", title: "Launcher", active: false };
const steam = { id: "2", title: "Steam", active: true };

type List = ReadonlyArray<SessionWindow> | null;

const renderPanel = async (windows: WindowsController) => {
  const result = render(<WindowsPanel windows={windows} />);
  await act(async () => {});
  return result;
};

const pressed = () =>
  screen
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent);

afterEach(() => {
  jest.useRealTimers();
});

describe("WindowsPanel", () => {
  it("показывает окна, отмечает текущее и переключает по клику", async () => {
    const focus = mock(async (_id: string): Promise<List> => [
      { ...game, active: true },
      { ...steam, active: false },
    ]);
    await renderPanel({ list: async () => [game, steam], focus });
    expect(pressed()).toEqual(["Steam"]);

    fireEvent.click(screen.getByRole("button", { name: "Launcher" }));
    await act(async () => {});
    expect(focus).toHaveBeenCalledWith("1");
    expect(pressed()).toEqual(["Launcher"]);
  });

  it("окно без заголовка можно выбрать", async () => {
    await renderPanel({
      list: async () => [{ ...game, title: "" }],
      focus: async () => [],
    });
    expect(
      screen.getByRole("button", { name: "Окно без названия" }),
    ).toBeTruthy();
  });

  it("говорит, если список не получить или он пуст", async () => {
    const first = await renderPanel({
      list: async () => null,
      focus: async () => null,
    });
    expect(screen.getByText("Не удалось получить список окон")).toBeTruthy();
    first.unmount();
    await renderPanel({ list: async () => [], focus: async () => [] });
    expect(screen.getByText("Открытых окон нет")).toBeTruthy();
  });

  it("ответ опроса, отправленного до переключения, отметку не возвращает", async () => {
    jest.useFakeTimers();
    let answerPoll: (value: List) => void = () => {};
    const list = mock(async (): Promise<List> => [game, steam]);
    await renderPanel({
      list,
      focus: async () => [
        { ...game, active: true },
        { ...steam, active: false },
      ],
    });
    list.mockImplementationOnce(
      () => new Promise((resolve) => (answerPoll = resolve)),
    );
    act(() => jest.advanceTimersByTime(3_000));
    expect(list).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Launcher" }));
    await act(async () => {});
    await act(async () => answerPoll([game, steam]));
    expect(pressed()).toEqual(["Launcher"]);
  });

  it("на список не смотрят — не опрашиваем, посмотрели снова — сразу перечитываем", async () => {
    jest.useFakeTimers();
    const windows = {
      list: mock(async (): Promise<List> => [game]),
      focus: async () => null,
    };
    const panel = await renderPanel(windows);
    panel.rerender(<WindowsPanel windows={windows} paused />);
    act(() => jest.advanceTimersByTime(30_000));
    expect(windows.list).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Launcher" })).toBeTruthy();
    panel.rerender(<WindowsPanel windows={windows} />);
    await act(async () => {});
    expect(windows.list).toHaveBeenCalledTimes(2);
  });

  it("закрытое меню список больше не просит", async () => {
    jest.useFakeTimers();
    const list = mock(async (): Promise<List> => [game]);
    const panel = await renderPanel({ list, focus: async () => null });
    panel.unmount();
    jest.advanceTimersByTime(10_000);
    expect(list).toHaveBeenCalledTimes(1);
  });
});
