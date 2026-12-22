// Кадры, показанные игрой: опрос `cg-game-fps`, пока игра идёт.
import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { parseGameFrames } from "../../src/supervisor/gameFrames";
import { type Harness, run, startReady } from "./harness";

const framesOf = (h: Harness) =>
  Effect.map(h.drainAll, (reports) =>
    reports.filter((report) => report._tag === "GameFrames"),
  );

const polls = (h: Harness) =>
  h.fake.state.execCalls.filter((cmd) =>
    cmd.includes("/usr/local/bin/cg-game-fps"),
  ).length;

const startGame = (h: Harness) =>
  Effect.gen(function* () {
    yield* startReady(h);
    h.fake.state.game = true;
    yield* h.tick("5 seconds");
  });

describe("parseGameFrames", () => {
  it("reads one line, skips junk", () => {
    expect(parseGameFrames("24.5\t90\n")).toEqual({ fps: 24.5, maxGapMs: 90 });
    for (const bad of ["", "\n", "x\t1\n", "60\n", "-1\t5\n", "1e9\t5\n"])
      expect(parseGameFrames(bad)).toBeUndefined();
  });
});

describe("game frames", () => {
  it("are reported every 5 s while the game runs", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.gameFps = { exitCode: 0, stdout: "24.5\t90\n" };
        yield* startReady(h);
        yield* h.tick("20 seconds");
        expect(polls(h)).toBe(0);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        const report = {
          _tag: "GameFrames",
          sessionId: "s1",
          fps: 24.5,
          maxGapMs: 90,
        } as const;
        expect(yield* framesOf(h)).toEqual([report]);
        yield* h.tick("5 seconds");
        yield* h.tick("5 seconds");
        expect(yield* framesOf(h)).toEqual([report, report]);
        h.fake.state.game = false;
        yield* h.tick("5 seconds");
        yield* h.drainAll;
        const before = polls(h);
        yield* h.tick("30 seconds");
        expect(polls(h)).toBe(before);
      }),
    ));

  it("no frames shown — no report, polling goes on", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.gameFps = { exitCode: 0, stdout: "" };
        yield* startGame(h);
        yield* h.tick("5 seconds");
        expect(yield* framesOf(h)).toEqual([]);
        h.fake.state.gameFps = { exitCode: 0, stdout: "60\t17\n" };
        yield* h.tick("5 seconds");
        expect(yield* framesOf(h)).toHaveLength(1);
      }),
    ));

  it("an image without the script is asked once", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startGame(h);
        yield* h.tick("30 seconds");
        expect(polls(h)).toBe(1);
        expect(yield* framesOf(h)).toEqual([]);
      }),
    ));

  it("a failed poll does not stop the next ones", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.gameFps = { exitCode: 1, stdout: "" };
        yield* startGame(h);
        h.fake.state.gameFps = { exitCode: 0, stdout: "60\t17\n" };
        yield* h.tick("5 seconds");
        expect(yield* framesOf(h)).toHaveLength(1);
      }),
    ));
});
