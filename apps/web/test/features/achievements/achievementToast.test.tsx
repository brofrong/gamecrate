import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { RegistryContext } from "@effect/atom-react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { mockRpc } from "../../moduleStubs";

const unopenedAtom = Atom.keepAlive(
  Atom.make<AsyncResult.AsyncResult<number, { readonly _tag: string }>>(
    AsyncResult.initial(),
  ),
);

mockRpc(() => ({ unopenedAtom }));

const { AchievementToast } = await import("../../../src/features/achievements");

afterEach(() => {
  cleanup();
  setSystemTime();
});

const show = (first?: number, showMs = 60) => {
  const registry = AtomRegistry.make();
  if (first !== undefined)
    registry.set(unopenedAtom, AsyncResult.success(first));
  render(
    <RegistryContext.Provider value={registry}>
      <AchievementToast showMs={showMs} />
    </RegistryContext.Provider>,
  );
  return (count: number) =>
    act(() => registry.set(unopenedAtom, AsyncResult.success(count)));
};

const toast = () => screen.queryByRole("status")?.textContent ?? "";
const sleep = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

describe("плашка во время игры", () => {
  it("старые нераспечатанные не показывает, даже если число пришло позже", () => {
    show(3);
    expect(toast()).toBe("");
    cleanup();
    const set = show();
    set(2);
    expect(toast()).toBe("");
  });

  it("новая — плашка без названия, потом пропадает", async () => {
    const set = show(0);
    set(1);
    expect(toast()).toContain("Новая ачивка");
    expect(toast()).toContain("Открой её после игры");
    await sleep(90);
    expect(toast()).toBe("");
  });

  it("несколько сразу — одна плашка с числом", () => {
    const set = show(1);
    set(4);
    expect(toast()).toContain("Новые ачивки: 3");
  });

  it("открыли на другом устройстве — молчит", () => {
    const set = show(3);
    set(1);
    expect(toast()).toBe("");
    set(2);
    expect(toast()).toContain("Новая ачивка");
  });

  it("не перехватывает мышь", () => {
    const set = show(0);
    set(1);
    expect(screen.getByRole("status").className).toContain(
      "pointer-events-none",
    );
  });
});
