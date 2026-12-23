import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const image = join(import.meta.dir, "../../../../images/session");
const read = (name: string) => readFileSync(join(image, name), "utf8");

/** Источники `COPY` из контекста сборки, без копий из других стадий. */
const copied = read("Dockerfile")
  .replaceAll("\\\n", " ")
  .split("\n")
  .filter((line) => /^COPY\s/.test(line) && !/\s--from=/.test(line))
  .flatMap((line) =>
    line
      .trim()
      .split(/\s+/)
      .slice(1)
      .filter((part) => !part.startsWith("--"))
      .slice(0, -1),
  );

const allowed = read(".dockerignore")
  .split("\n")
  .filter((line) => line.startsWith("!"))
  .map((line) => line.slice(1));

describe("the session image build context", () => {
  it("lets through everything the Dockerfile copies", () => {
    expect(copied).toContain("cg-launch");
    const missing = copied.filter(
      (source) =>
        !allowed.some((path) =>
          path.endsWith("/")
            ? `${source.replace(/\/$/, "")}/`.startsWith(path)
            : source === path,
        ),
    );
    expect(missing).toEqual([]);
  });
});
