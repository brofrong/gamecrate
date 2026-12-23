import { describe, expect, it, mock } from "bun:test";
import {
  createFlow,
  type Flow,
  IDLE_MS,
  MAX_CHIPS,
  pressKey,
  stepFlow,
  stillFlow,
} from "../../../../src/features/landing/tech/flow";

let id = 0;
const io = (onAutoPress: () => void = () => {}) => ({
  live: true,
  snapshot: () => ++id,
  release: mock((_: number) => {}),
  onAutoPress,
});
/** Прогоняет сцену шагами 16 мс, пока `until` не выполнится. */
const run = (
  flow: Flow<number>,
  from: number,
  deps: ReturnType<typeof io>,
  until: () => boolean,
) => {
  let now = from;
  for (let i = 0; i < 2000 && !until(); i++) {
    now += 16;
    stepFlow(flow, 0.016, now, deps);
  }
  expect(until()).toBe(true);
  return now;
};

describe("полёт кадров и нажатий", () => {
  it("нажатие доходит до сервера и возвращается кадром с той же буквой", () => {
    const flow = createFlow<number>();
    const deps = io();
    pressKey(flow, "D", 0);
    let now = run(flow, 0, deps, () => flow.heat === 1);
    now = run(flow, now, deps, () => flow.frames.some((f) => f.key === "D"));
    run(flow, now, deps, () => flow.flash === 1);
    expect(flow.frames.some((f) => f.key === "D")).toBe(false);
  });

  it("два нажатия подряд получают два ответа", () => {
    const flow = createFlow<number>();
    pressKey(flow, "A", 0);
    pressKey(flow, "S", 0);
    const seen = new Set<string>();
    run(flow, 0, io(), () => {
      for (const f of flow.frames) if (f.key) seen.add(f.key);
      return seen.size === 2;
    });
    expect([...seen].sort()).toEqual(["A", "S"]);
  });

  it("прокрутили назад — всё убрано, снимки отданы", () => {
    const flow = createFlow<number>();
    const deps = io();
    pressKey(flow, "W", 0);
    run(flow, 0, deps, () => flow.frames.length >= 3);
    deps.release.mockClear();
    const flying = flow.frames.length;
    stepFlow(flow, 0.016, 5000, { ...deps, live: false });
    expect([flow.frames.length, flow.chips.length, flow.heat]).toEqual([
      0, 0, 0,
    ]);
    expect(deps.release).toHaveBeenCalledTimes(flying);
  });

  it("после долгой паузы вкладки вылетает один кадр, а не пачка", () => {
    const flow = createFlow<number>();
    stepFlow(flow, 60, 60_000, io());
    expect(flow.frames.length).toBe(1);
    expect(flow.frames[0]?.u).toBeLessThan(0.1);
  });

  it("частые нажатия не переполняют путь", () => {
    const flow = createFlow<number>();
    const taken = Array.from({ length: 50 }, () => pressKey(flow, "W", 0));
    expect(taken.filter(Boolean).length).toBe(MAX_CHIPS);
    expect(flow.chips.length).toBe(MAX_CHIPS);
  });

  it("без нажатий сцена нажимает сама, при игре — молчит", () => {
    const flow = createFlow<number>();
    const onAutoPress = mock(() => {});
    pressKey(flow, "A", 1000);
    stepFlow(flow, 0.016, 1000 + IDLE_MS - 1, io(onAutoPress));
    expect(onAutoPress).not.toHaveBeenCalled();
    stepFlow(flow, 0.016, 1000 + IDLE_MS + 1, io(onAutoPress));
    expect(onAutoPress).toHaveBeenCalledTimes(1);
  });

  it("неподвижная сцена: кадры расставлены, нажатий нет", () => {
    const flow = stillFlow(() => 1);
    expect(flow.frames.length).toBe(5);
    expect(flow.chips.length).toBe(0);
  });
});
