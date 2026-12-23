import { describe, expect, it } from "bun:test";
import { pushFromCursor } from "../../../../src/features/landing/tech/drawScene";

describe("кадр обходит курсор", () => {
  it("пиксель рядом отодвигается от курсора", () => {
    const [x, y] = pushFromCursor(100, 100, { x: 130, y: 100 }, 95);
    expect(x).toBeLessThan(100);
    expect(y).toBe(100);
  });

  it("дальний пиксель и пиксель под самым курсором стоят на месте", () => {
    expect(pushFromCursor(100, 100, { x: 900, y: 100 }, 95)).toEqual([
      100, 100,
    ]);
    expect(pushFromCursor(100, 100, { x: 100, y: 100 }, 95)).toEqual([
      100, 100,
    ]);
  });
});
