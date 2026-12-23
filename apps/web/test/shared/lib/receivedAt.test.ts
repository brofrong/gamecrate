import { describe, expect, it } from "bun:test";
import { markReceived, receivedAt } from "../../../src/shared/lib/receivedAt";

describe("receivedAt", () => {
  it("помнит момент получения, а не первого показа", () => {
    const value = {};
    markReceived(value, 1_000);
    expect(receivedAt(value)).toBe(1_000);
  });

  it("без отметки — первое обращение, дальше не меняется", () => {
    const value = {};
    const first = receivedAt(value);
    expect(Math.abs(first - Date.now())).toBeLessThan(1_000);
    expect(receivedAt(value)).toBe(first);
  });
});
