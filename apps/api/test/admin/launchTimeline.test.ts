import { describe, expect, it } from "bun:test";
import type { AdminLaunch } from "@cg/rpc";
import {
  launchTimeline,
  summarize,
  type LaunchFacts,
} from "../../src/admin/launchTimeline";

const T0 = Date.parse("2026-12-14T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000);

const facts = (over: Partial<LaunchFacts>): LaunchFacts => ({
  sessionId: "s1",
  appId: 570,
  gameName: "Dota 2",
  user: "u1@example.com",
  createdAt: at(0),
  failReason: null,
  states: [],
  stages: [],
  installStages: [],
  cloud: null,
  ...over,
});

const phases = (l: AdminLaunch) => l.phases.map((p) => [p.phase, p.ms]);

describe("launchTimeline", () => {
  it("queue then launch until visible", () => {
    const l = launchTimeline(
      facts({
        states: [
          { state: "queued", at: at(0) },
          { state: "starting", at: at(30) },
          { state: "playing", at: at(90) },
        ],
        stages: [
          { stage: "computer", at: at(31) },
          { stage: "steam", at: at(40) },
          { stage: "visible", at: at(100) },
        ],
      }),
      at(1000),
    );
    expect(phases(l)).toEqual([
      ["queue", 30_000],
      ["launch", 70_000],
    ]);
    expect(l.phases[1]?.startedAt).toBe(at(30).toISOString());
    expect(l.totalMs).toBe(100_000);
    expect(l.outcome).toBe("played");
    expect(l.brokeAt).toBeNull();
    expect(l.withInstall).toBe(false);
    expect(l.launchStages).toEqual([
      { stage: "computer", ms: 9_000 },
      { stage: "steam", ms: 60_000 },
    ]);
  });

  it("cloud splits the first queue", () => {
    const l = launchTimeline(
      facts({
        states: [
          { state: "queued", at: at(0) },
          { state: "starting", at: at(300) },
        ],
        stages: [{ stage: "visible", at: at(400) }],
        cloud: { createdAt: at(-60), readyAt: at(200) },
      }),
      at(1000),
    );
    expect(phases(l)).toEqual([
      ["cloud", 200_000],
      ["queue", 100_000],
      ["launch", 100_000],
    ]);
  });

  it("cloud for another server is absent", () => {
    const l = launchTimeline(
      facts({
        states: [
          { state: "queued", at: at(0) },
          { state: "starting", at: at(300) },
        ],
        stages: [{ stage: "visible", at: at(400) }],
      }),
      at(1000),
    );
    expect(phases(l)).toEqual([
      ["queue", 300_000],
      ["launch", 100_000],
    ]);
  });

  it("install, after install, launch", () => {
    const l = launchTimeline(
      facts({
        states: [
          { state: "queued", at: at(0) },
          { state: "installing", at: at(10) },
          { state: "queued", at: at(400) },
          { state: "starting", at: at(405) },
        ],
        stages: [{ stage: "visible", at: at(500) }],
        installStages: [
          { stage: "preparing", at: at(5) },
          { stage: "downloading", at: at(100) },
          { stage: "moving", at: at(350) },
        ],
      }),
      at(1000),
    );
    expect(phases(l)).toEqual([
      ["queue", 10_000],
      ["install", 390_000],
      ["afterInstall", 5_000],
      ["launch", 95_000],
    ]);
    expect(l.withInstall).toBe(true);
    expect(l.installStages).toEqual([
      { stage: "preparing", ms: 90_000 },
      { stage: "downloading", ms: 250_000 },
      { stage: "moving", ms: 50_000 },
    ]);
  });

  it("rollback repeats phases", () => {
    const l = launchTimeline(
      facts({
        states: [
          { state: "queued", at: at(0) },
          { state: "starting", at: at(10) },
          { state: "queued", at: at(20) },
          { state: "starting", at: at(30) },
        ],
        stages: [{ stage: "visible", at: at(40) }],
      }),
      at(1000),
    );
    expect(phases(l)).toEqual([
      ["queue", 10_000],
      ["launch", 10_000],
      ["queue", 10_000],
      ["launch", 10_000],
    ]);
  });

  it("playing without visible then ended is gaveUp at the launch stage", () => {
    const l = launchTimeline(
      facts({
        states: [
          { state: "queued", at: at(0) },
          { state: "starting", at: at(10) },
          { state: "playing", at: at(25) },
          { state: "stopping", at: at(60) },
          { state: "ended", at: at(70) },
        ],
        stages: [
          { stage: "computer", at: at(11) },
          { stage: "loading", at: at(20) },
        ],
      }),
      at(1000),
    );
    expect(l.outcome).toBe("gaveUp");
    expect(l.brokeAt).toEqual({ phase: "launch", stage: "loading" });
    expect(l.totalMs).toBe(60_000);
    expect(l.launchStages).toEqual([
      { stage: "computer", ms: 9_000 },
      { stage: "loading", ms: 40_000 },
    ]);
  });

  it("failed with reason", () => {
    const l = launchTimeline(
      facts({
        failReason: "Не удалось установить игру",
        states: [
          { state: "queued", at: at(0) },
          { state: "installing", at: at(5) },
          { state: "failed", at: at(50) },
        ],
        installStages: [{ stage: "downloading", at: at(6) }],
      }),
      at(1000),
    );
    expect(l.outcome).toBe("failed");
    expect(l.failReason).toBe("Не удалось установить игру");
    expect(l.brokeAt).toEqual({ phase: "install", stage: "downloading" });
    expect(l.installStages).toEqual([{ stage: "downloading", ms: 44_000 }]);
  });

  it("in progress", () => {
    const l = launchTimeline(
      facts({
        states: [
          { state: "queued", at: at(0) },
          { state: "installing", at: at(5) },
        ],
      }),
      at(100),
    );
    expect(l.outcome).toBe("inProgress");
    expect(l.brokeAt).toBeNull();
    expect(l.totalMs).toBe(100_000);
    expect(phases(l)).toEqual([
      ["queue", 5_000],
      ["install", 95_000],
    ]);
  });
});

const launch = (
  outcome: AdminLaunch["outcome"],
  parts: ReadonlyArray<
    readonly [AdminLaunch["phases"][number]["phase"], number]
  >,
  brokeAt: AdminLaunch["brokeAt"] = null,
): AdminLaunch => ({
  sessionId: crypto.randomUUID(),
  appId: 570,
  gameName: "Dota 2",
  user: "u",
  createdAt: at(0).toISOString(),
  outcome,
  failReason: null,
  brokeAt,
  totalMs: parts.reduce((s, [, ms]) => s + ms, 0),
  withInstall: parts.some(([p]) => p === "install"),
  phases: parts.map(([phase, ms]) => ({
    phase,
    ms,
    startedAt: at(0).toISOString(),
  })),
  launchStages: [],
  installStages: [],
});

describe("summarize", () => {
  it("medians over played launches with the 5 s threshold and the most common break", () => {
    const s = summarize([
      launch("played", [
        ["queue", 2_000],
        ["launch", 60_000],
      ]),
      launch("played", [
        ["queue", 10_000],
        ["launch", 70_000],
      ]),
      launch("played", [
        ["queue", 20_000],
        ["launch", 80_000],
      ]),
      launch("inProgress", [["queue", 900_000]]),
      launch("gaveUp", [["install", 100_000]], {
        phase: "install",
        stage: "downloading",
      }),
      launch("gaveUp", [["install", 100_000]], {
        phase: "install",
        stage: "downloading",
      }),
      launch("failed", [["launch", 100_000]], {
        phase: "launch",
        stage: "steam",
      }),
    ]);
    expect(s.toPlay).toEqual({ medianMs: 80_000, p90Ms: 96_000, count: 3 });
    expect(s.rows).toEqual([
      {
        phase: "queue",
        stage: null,
        medianMs: 15_000,
        p90Ms: 19_000,
        count: 2,
      },
      {
        phase: "launch",
        stage: null,
        medianMs: 70_000,
        p90Ms: 78_000,
        count: 3,
      },
    ]);
    expect(s.notPlayed).toBe(3);
    expect(s.finished).toBe(6);
    expect(s.topBreak).toEqual({
      phase: "install",
      stage: "downloading",
      count: 2,
    });
  });

  it("repeated phases are summed within a launch", () => {
    const s = summarize([
      launch("played", [
        ["queue", 3_000],
        ["launch", 10_000],
        ["queue", 3_000],
        ["launch", 10_000],
      ]),
    ]);
    expect(s.rows).toEqual([
      { phase: "queue", stage: null, medianMs: 6_000, p90Ms: 6_000, count: 1 },
      {
        phase: "launch",
        stage: null,
        medianMs: 20_000,
        p90Ms: 20_000,
        count: 1,
      },
    ]);
  });

  it("no launches gives empty summary", () => {
    expect(summarize([])).toEqual({
      toPlay: null,
      rows: [],
      notPlayed: 0,
      finished: 0,
      topBreak: null,
    });
  });
});
