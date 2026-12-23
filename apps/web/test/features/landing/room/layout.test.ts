import { describe, expect, it } from "bun:test";
import {
  AUTOPLAY_ORDER,
  roomGames,
} from "../../../../src/features/landing/room/games";
import {
  COLUMNS,
  columnAngle,
  gameAngle,
  lightDelayMs,
  roomCovers,
} from "../../../../src/features/landing/room/layout";

describe("раскладка комнаты", () => {
  it("каждая игра с роликом стоит один раз, в среднем ряду", () => {
    const playable = roomCovers.filter((c) => c.game !== undefined);
    expect(playable.map((c) => c.appId)).toEqual(roomGames.map((g) => g.id));
    for (const c of playable) {
      expect(c.row).toBe(1);
      expect(columnAngle(c.column)).toBe(gameAngle(c.game as number));
      expect(roomCovers.filter((o) => o.appId === c.appId)).toHaveLength(1);
    }
  });

  it("поворот к любой игре не показывает край стены", () => {
    const wall = columnAngle(COLUMNS - 1);
    roomGames.forEach((_, i) =>
      expect(wall - Math.abs(gameAngle(i))).toBeGreaterThan(45),
    );
  });

  it("свет идёт от центра к краям", () => {
    const at = (column: number, row: number) =>
      lightDelayMs({ column, row, appId: 1 });
    expect(at(8, 1)).toBeLessThan(at(12, 1));
    expect(at(8, 1)).toBeLessThan(at(8, 0));
  });

  it("сама комната показывает все игры", () => {
    expect([...AUTOPLAY_ORDER].sort()).toEqual(roomGames.map((_, i) => i));
  });
});
