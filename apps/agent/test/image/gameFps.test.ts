import { describe, expect, it } from "bun:test";
import { join } from "node:path";

// Скрипт образа сессии; счёт проверяется без X-сервера — на готовых отметках времени.
const script = join(import.meta.dir, "../../../../images/session/cg-game-fps");

const summarize = (stamps: ReadonlyArray<number>, from: number, to: number) => {
  const { stdout, stderr } = Bun.spawnSync([
    "python3",
    "-B",
    "-c",
    `
import json, sys
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
loader = SourceFileLoader("fps", sys.argv[1])
module = module_from_spec(spec_from_loader("fps", loader))
loader.exec_module(module)
print(json.dumps(module.summarize(*json.loads(sys.argv[2]))))
`,
    script,
    JSON.stringify([stamps, from, to]),
  ]);
  expect(stderr.toString()).toBe("");
  return JSON.parse(stdout.toString()) as [number, number] | null;
};

/** Кадры каждые `step` мкс на отрезке `[from, to)`. */
const every = (step: number, from: number, to: number) =>
  Array.from(
    { length: Math.floor((to - from) / step) },
    (_, i) => from + i * step,
  );

describe("cg-game-fps", () => {
  it("counts shown frames per second and the longest pause", () => {
    expect(summarize(every(40_000, 0, 4_000_000), 0, 4_000_000)).toEqual([
      25, 40,
    ]);
    // Секунда тишины посередине.
    expect(
      summarize(
        [
          ...every(20_000, 0, 2_000_000),
          ...every(20_000, 3_000_000, 4_000_000),
        ],
        0,
        4_000_000,
      ),
    ).toEqual([37.5, 1_020]);
  });

  it("a freeze that touches the edge of the measurement counts", () => {
    expect(summarize(every(20_000, 0, 1_000_000), 0, 4_000_000)).toEqual([
      12.5, 3_020,
    ]);
  });

  it("no frames — no answer", () => {
    expect(summarize([], 0, 4_000_000)).toBeNull();
  });

  it("rejects a wrong duration", () => {
    for (const args of [[], ["x"], ["0"], ["61"]])
      expect(Bun.spawnSync(["python3", "-B", script, ...args]).exitCode).toBe(
        2,
      );
  });
});
