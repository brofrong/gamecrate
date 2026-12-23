import { describe, expect, it } from "bun:test";
import { isNewerVersion } from "../../../src/shared/lib/androidApp";

describe("isNewerVersion", () => {
  it("compares versions by number, not as text", () => {
    expect(isNewerVersion("0.1.10", "0.1.9")).toBe(true);
    expect(isNewerVersion("0.2.0", "0.1.9")).toBe(true);
    expect(isNewerVersion("1.0.0", "0.9.9")).toBe(true);
    expect(isNewerVersion("0.1.3", "0.1.3")).toBe(false);
    expect(isNewerVersion("0.1.2", "0.1.3")).toBe(false);
    expect(isNewerVersion("0.1.9", "0.2.0")).toBe(false);
  });

  it("an unreadable version is never newer", () => {
    expect(isNewerVersion("soon", "0.1.2")).toBe(false);
    expect(isNewerVersion("0.2.0-rc.1", "0.1.2")).toBe(false);
    expect(isNewerVersion("0.2.0", "")).toBe(false);
  });
});
