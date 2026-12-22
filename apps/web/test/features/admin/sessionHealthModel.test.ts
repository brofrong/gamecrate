import { describe, expect, it } from "bun:test";
import type { SessionHealth } from "@cg/rpc";
import {
  healthCells,
  healthColumns,
  healthShares,
  healthSpans,
} from "../../../src/features/admin/sessionHealthModel";

const start = Date.parse("2026-12-22T15:00:00Z");
const iso = (seconds: number) => new Date(start + seconds * 1000).toISOString();

type Stream = SessionHealth["stream"][number];

const stream = (seconds: number, patch: Partial<Stream> = {}): Stream => ({
  at: iso(seconds),
  fps: 60,
  encodedFps: 60,
  lossPercent: 0,
  rttMs: 12,
  jitterMs: 4,
  decodeMs: 3,
  framesDropped: 0,
  mbps: 18,
  gpuPercent: 40,
  cpuPercent: 30,
  ...patch,
});
const game = (seconds: number, fps = 60, maxGapMs = 18) => ({
  at: iso(seconds),
  fps,
  maxGapMs,
});

describe("healthCells", () => {
  it("joins the browser's points with the nearest game frames", () => {
    const cells = healthCells({
      stream: [stream(0), stream(5), stream(10)],
      // Агент меряет в своей фазе.
      game: [game(2), game(7, 24), game(12, 24)],
    });
    expect(cells.map((cell) => cell.game?.fps)).toEqual([60, 24, 24]);
    expect(cells.map((cell) => cell.causes.map(({ kind }) => kind))).toEqual([
      [],
      ["game"],
      ["game"],
    ]);
  });

  it("game frames without the browser's points are kept", () => {
    const cells = healthCells({
      stream: [stream(0)],
      game: [game(1), game(60, 20)],
    });
    expect(cells).toHaveLength(2);
    expect(cells[1]).toMatchObject({ at: start + 60_000, stream: null });
    expect(cells[1]!.causes.map(({ text }) => text)).toEqual([
      "Лагает игра: 20 FPS",
    ]);
  });

  it("nothing measured — nothing to show", () => {
    expect(healthCells({ stream: [], game: [] })).toEqual([]);
  });
});

describe("healthSpans", () => {
  it("merges neighbours of one cause and keeps the worst reading", () => {
    const spans = healthSpans(
      healthCells({
        stream: [
          stream(0),
          stream(5, { lossPercent: 3 }),
          stream(10, { lossPercent: 9 }),
          stream(15, { lossPercent: 0 }),
          stream(20, { lossPercent: 4 }),
          stream(25),
          stream(30),
          stream(35, { decodeMs: 30 }),
        ],
        game: [],
      }),
    );
    // Одна хорошая точка внутри плохого места его не рвёт.
    expect(spans).toEqual([
      {
        kind: "network",
        from: start + 5_000,
        to: start + 25_000,
        text: "Лагает сеть: потери 9 %",
      },
      {
        kind: "device",
        from: start + 35_000,
        to: start + 40_000,
        text: "Не успевает компьютер: 30 мс на кадр",
      },
    ]);
  });
});

describe("healthShares", () => {
  it("is the share of measured time per cause", () => {
    const cells = healthCells({
      stream: [
        stream(0, { lossPercent: 5 }),
        stream(5),
        stream(10),
        stream(15),
      ],
      game: [game(0), game(5, 20), game(10, 20), game(15)],
    });
    expect(healthShares(cells)).toEqual({
      network: 0.25,
      device: 0,
      server: 0,
      game: 0.5,
    });
  });
});

describe("healthColumns", () => {
  it("keeps the worst value when points are squeezed", () => {
    const columns = healthColumns(
      healthCells({
        stream: [
          stream(0),
          stream(5, { lossPercent: 9, fps: 30 }),
          stream(10, { rttMs: 200 }),
          stream(15),
        ],
        game: [],
      }),
      2,
    );
    expect(columns).toHaveLength(2);
    expect(columns[0]).toMatchObject({
      from: start,
      to: start + 10_000,
      lossPercent: 9,
      fps: 30,
      kinds: ["network"],
    });
    expect(columns[1]).toMatchObject({ rttMs: 200, lossPercent: 0 });
  });

  it("marks a hole in the data so that the line breaks there", () => {
    const columns = healthColumns(
      healthCells({ stream: [stream(0), stream(5), stream(60)], game: [] }),
      100,
    );
    expect(columns.map(({ afterHole }) => afterHole)).toEqual([
      false,
      false,
      true,
    ]);
  });
});
