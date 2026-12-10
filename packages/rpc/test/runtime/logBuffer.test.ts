import { describe, expect, it } from "bun:test";
import { LogBuffer } from "../../src/runtime/logBuffer";

describe("LogBuffer", () => {
  it("drops oldest over limits and reports the count first", () => {
    const buffer = new LogBuffer<number>({
      maxItems: 3,
      maxBytes: 1_000_000,
      sizeOf: () => 1,
      dropped: (n) => -n,
    });
    for (const n of [1, 2, 3, 4, 5]) buffer.push(n);
    expect(buffer.take(10)).toEqual([-2, 3, 4, 5]);
  });

  it("drops by bytes before the item count limit is reached", () => {
    const buffer = new LogBuffer<string>({
      maxItems: 100,
      maxBytes: 5,
      sizeOf: (s) => s.length,
      dropped: (n) => `dropped:${n}`,
    });
    buffer.push("aa");
    buffer.push("bb");
    buffer.push("cc"); // суммарно 6 байт > 5 → старейшая "aa" выброшена
    expect(buffer.take(10)).toEqual(["dropped:1", "bb", "cc"]);
  });

  it("putBack returns a failed batch to the head", () => {
    const buffer = new LogBuffer<number>({
      maxItems: 10,
      maxBytes: 1_000_000,
      sizeOf: () => 1,
      dropped: (n) => -n,
    });
    buffer.push(1);
    buffer.push(2);
    buffer.push(3);
    const taken = buffer.take(2);
    expect(taken).toEqual([1, 2]);
    buffer.putBack(taken);
    expect(buffer.take(10)).toEqual([1, 2, 3]);
  });
});
