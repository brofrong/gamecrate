import { describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  prewarm,
  prewarmBudget,
  prewarmPlan,
} from "../../src/supervisor/prewarm";

const GiB = 1024 ** 3;

describe("prewarm", () => {
  it("budget is an eighth of the memory, at most 2 GiB", () => {
    expect(prewarmBudget(8 * GiB)).toBe(GiB);
    expect(prewarmBudget(64 * GiB)).toBe(2 * GiB);
  });

  it("small files first; a file over the budget is not started", () => {
    const file = (path: string, size: number) => ({ path, size });
    expect(
      prewarmPlan(
        [file("pak", 1000), file("cfg", 1), file("exe", 40), file("dll", 9)],
        60,
      ).map(({ path }) => path),
    ).toEqual(["cfg", "dll", "exe"]);
  });

  it("reads files recursively, skips links and survives missing directories", async () => {
    const root = mkdtempSync(join(tmpdir(), "cg-prewarm-"));
    try {
      mkdirSync(join(root, "game/data"), { recursive: true });
      mkdirSync(join(root, "outside"));
      writeFileSync(join(root, "outside/secret"), "x".repeat(500));
      writeFileSync(join(root, "game/run"), "x".repeat(10));
      writeFileSync(join(root, "game/data/pak"), "x".repeat(3 * 1024 * 1024));
      writeFileSync(join(root, "game/empty"), "");
      symlinkSync(join(root, "outside"), join(root, "game/link"));
      symlinkSync(join(root, "outside/secret"), join(root, "game/file-link"));
      expect(
        await Effect.runPromise(
          prewarm([join(root, "game"), join(root, "nowhere")]),
        ),
      ).toEqual({ files: 2, bytes: 3 * 1024 * 1024 + 10 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
