// С чего играют: отчёт уходит после минуты видимой игры, про геймпад — отдельно.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { RegistryProvider } from "@effect/atom-react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { mockRpc } from "../../moduleStubs";

type Report = {
  readonly sessionId: string;
  readonly deviceId: string | null;
  readonly with: string;
  readonly timeZone: string;
};
const reports: Array<Report> = [];
let failures = 0;

mockRpc(() => ({
  playReportAtom: Atom.fn((arg: { payload: Report }) => {
    reports.push(arg.payload);
    return failures-- > 0 ? Effect.fail("нет сети") : Effect.void;
  }),
}));

const { usePlayReport } = await import("../../../src/features/achievements");

/** Вместо минуты и секунды: ждать минуту в тесте незачем. */
const timing = { afterMs: 150, tickMs: 10, retryMs: 50 };
const wait = (ms: number) => act(() => Bun.sleep(ms));

const start = (props: { sessionId: string; playing: boolean }) =>
  renderHook(
    ({ sessionId, playing }: { sessionId: string; playing: boolean }) =>
      usePlayReport(sessionId, playing, timing),
    { initialProps: props, wrapper: RegistryProvider },
  );

let visibility: DocumentVisibilityState = "visible";
const screenSize = (width: number, height: number) => {
  for (const [name, value] of Object.entries({ width, height }))
    Object.defineProperty(window.screen, name, { configurable: true, value });
};
const pointer = (coarse: boolean) => {
  window.matchMedia = ((query: string) =>
    ({
      matches: coarse && query === "(pointer: coarse)",
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
};

beforeEach(() => {
  reports.length = 0;
  failures = 0;
  visibility = "visible";
  localStorage.clear();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  for (const name of ["width", "height"])
    Reflect.deleteProperty(window.screen, name);
});

describe("usePlayReport", () => {
  it("минута игры — один отчёт; номер устройства переживает перезагрузку", async () => {
    const first = start({ sessionId: "s1", playing: true });
    await wait(30);
    expect(reports).toEqual([]);
    await wait(300);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      sessionId: "s1",
      with: "browser",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(reports[0]?.deviceId).toMatch(/^[\w-]{8,64}$/);
    first.unmount();
    start({ sessionId: "s2", playing: true });
    await wait(300);
    expect(reports[1]?.deviceId).toBe(reports[0]?.deviceId ?? "");
  });

  it("загрузка и скрытая вкладка не считаются, минута копится по частям", async () => {
    const hook = start({ sessionId: "s1", playing: false });
    await wait(200);
    visibility = "hidden";
    hook.rerender({ sessionId: "s1", playing: true });
    await wait(200);
    expect(reports).toEqual([]);
    visibility = "visible";
    await wait(90);
    hook.rerender({ sessionId: "s1", playing: false });
    await wait(200);
    expect(reports).toEqual([]);
    hook.rerender({ sessionId: "s1", playing: true });
    await wait(120);
    expect(reports).toHaveLength(1);
  });

  it("следующая сессия на той же странице — свой отчёт", async () => {
    const hook = start({ sessionId: "s1", playing: true });
    await wait(300);
    hook.rerender({ sessionId: "s2", playing: true });
    await wait(30);
    expect(reports.map(({ sessionId }) => sessionId)).toEqual(["s1"]);
    await wait(300);
    expect(reports.map(({ sessionId }) => sessionId)).toEqual(["s1", "s2"]);
  });

  it("сеть подвела — повторяет до успеха", async () => {
    failures = 2;
    start({ sessionId: "s1", playing: true });
    await wait(600);
    expect(reports).toHaveLength(3);
  });

  it("хранилище закрыто — без номера", async () => {
    const real = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: () => {
        throw new DOMException("закрыто", "SecurityError");
      },
    });
    try {
      start({ sessionId: "s1", playing: true });
      await wait(300);
      expect(reports[0]?.deviceId).toBeNull();
    } finally {
      if (real) Object.defineProperty(window, "localStorage", real);
    }
  });

  it("телефон — палец и узкий экран; планшет — браузер", async () => {
    pointer(true);
    screenSize(915, 412);
    start({ sessionId: "s1", playing: true });
    await wait(300);
    cleanup();
    screenSize(1180, 820);
    start({ sessionId: "s2", playing: true });
    await wait(300);
    cleanup();
    pointer(false);
    screenSize(915, 412);
    start({ sessionId: "s3", playing: true });
    await wait(300);
    expect(reports.map((report) => report.with)).toEqual([
      "phone",
      "browser",
      "browser",
    ]);
  });

  it("приложение для компьютера", async () => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke: async () => ({ version: "0.1.1", os: "macos" }),
      },
    });
    start({ sessionId: "s1", playing: true });
    await wait(300);
    expect(reports[0]?.with).toBe("app");
  });

  it("геймпад: сразу, один раз и только в игре; не дошло — со следующим нажатием", async () => {
    const hook = start({ sessionId: "s1", playing: false });
    await act(async () => hook.result.current.onGamepad());
    expect(reports).toEqual([]);
    hook.rerender({ sessionId: "s1", playing: true });
    failures = 1;
    await act(async () => hook.result.current.onGamepad());
    await act(async () => hook.result.current.onGamepad());
    await act(async () => hook.result.current.onGamepad());
    expect(reports.map((report) => report.with)).toEqual([
      "gamepad",
      "gamepad",
    ]);
  });
});
