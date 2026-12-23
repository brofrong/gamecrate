import { describe, expect, it } from "bun:test";
import {
  defaultLayout,
  setOff,
  setOpacity,
} from "../../../src/features/gamepad/layout";
import { createGamepadStore } from "../../../src/features/gamepad/storage";

const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};

const common = setOpacity(defaultLayout, 40);
const own = setOff(defaultLayout, "L3", true);

describe("хранилище раскладок", () => {
  it("общая и своя раскладка переживают перезагрузку; гость видит общую", () => {
    const storage = memory();
    const first = createGamepadStore(() => storage);
    expect(first.layout(620)).toEqual({ layout: defaultLayout, own: false });
    first.saveCommon(common);
    first.saveGame(620, own);

    const store = createGamepadStore(() => storage);
    expect(store.layout(620)).toEqual({ layout: own, own: true });
    expect(store.layout(1)).toEqual({ layout: common, own: false });
    expect(store.layout("guest")).toEqual({ layout: common, own: false });
    expect(store.common()).toEqual(common);

    store.dropGame(620);
    expect(createGamepadStore(() => storage).layout(620).own).toBe(false);
  });

  it("выбор «скрыть или показать» — по игре, у гостя свой", () => {
    const storage = memory();
    createGamepadStore(() => storage).setChoice(620, "hidden");
    createGamepadStore(() => storage).setChoice("guest", "shown");
    const store = createGamepadStore(() => storage);
    expect(store.choice(620)).toBe("hidden");
    expect(store.choice(1)).toBeNull();
    expect(store.choice("guest")).toBe("shown");
  });

  it("правка в другой вкладке не теряется", () => {
    const storage = memory();
    const one = createGamepadStore(() => storage);
    const two = createGamepadStore(() => storage);
    one.saveGame(620, own);
    two.saveCommon(common);
    const store = createGamepadStore(() => storage);
    expect(store.layout(620).own).toBe(true);
    expect(store.common()).toEqual(common);
  });

  it("битая запись — заводские значения", () => {
    for (const raw of [
      "{",
      "null",
      "[]",
      '{"common":7,"games":{"620":5},"choices":{"620":"maybe"}}',
    ]) {
      const store = createGamepadStore(() => memory({ "cg.gamepad.v1": raw }));
      expect(store.layout(620)).toEqual({ layout: defaultLayout, own: false });
      expect(store.choice(620)).toBeNull();
    }
  });

  it("хранилище запрещено — настройки живут в памяти", () => {
    const denied = () => {
      throw new Error("denied");
    };
    for (const storage of [
      denied,
      () => ({ getItem: () => null, setItem: denied }),
    ]) {
      const store = createGamepadStore(storage);
      store.saveCommon(common);
      store.setChoice(620, "hidden");
      expect(store.common()).toEqual(common);
      expect(store.choice(620)).toBe("hidden");
    }
  });
});
