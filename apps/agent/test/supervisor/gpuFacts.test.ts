import { describe, expect, it } from "bun:test";
import { parseGpuFacts } from "../../src/supervisor/gpuFacts";

const GOOD = [
  "SELKIES_GPU_RENDER_NODE=/dev/dri/renderD128",
  "SELKIES_GPU_DRIVER=nvidia",
  "SELKIES_GPU_PRESENT=true",
  "SELKIES_GPU_ACCELERATED=true",
];

describe("parseGpuFacts", () => {
  it("keeps a known answer as is", () => {
    expect(parseGpuFacts(`${GOOD.join("\n")}\n`)).toBe(GOOD.join("\n"));
  });

  it("rejects an answer without a working GPU", () => {
    for (const missing of ["PRESENT", "ACCELERATED"])
      expect(
        parseGpuFacts(
          GOOD.map((line) =>
            line === `SELKIES_GPU_${missing}=true`
              ? `SELKIES_GPU_${missing}=false`
              : line,
          ).join("\n"),
        ),
      ).toBeUndefined();
  });

  it("rejects anything that is not a GPU fact", () => {
    for (const line of [
      "LD_PRELOAD=/tmp/x.so",
      "SELKIES_GPU_DRIVER=$(id)",
      "SELKIES_GPU_DRIVER=a b",
      "",
    ])
      expect(parseGpuFacts([line, ...GOOD].join("\n"))).toBeUndefined();
  });

  it("rejects an answer that is too long", () => {
    const many = Array.from({ length: 40 }, (_, i) => `SELKIES_GPU_X${i}=1`);
    expect(parseGpuFacts([...GOOD, ...many].join("\n"))).toBeUndefined();
  });
});
