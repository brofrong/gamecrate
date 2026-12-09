import { describe, expect, it } from "bun:test";
import { isFinishing, type SessionView } from "../src/session";

const base: SessionView = {
  id: "s1",
  appId: 620,
  gameName: "Portal 2",
  state: "playing",
  streamReady: true,
  failReason: null,
  idleDeadline: null,
  installPercent: null,
  stage: null,
  installStage: null,
  hadInstall: false,
  timing: null,
  playedSeconds: 0,
  previousPlayedAt: null,
  createdAt: "2026-10-17T10:00:00.000Z",
  queue: null,
  limit: null,
  stopRequested: false,
  installExpected: false,
  streamToken: null,
  steamDialog: null,
};

describe("isFinishing", () => {
  it("is true for stopRequested or stopping", () => {
    expect(isFinishing({ ...base, state: "playing", stopRequested: false })).toBe(
      false,
    );
    expect(isFinishing({ ...base, state: "playing", stopRequested: true })).toBe(
      true,
    );
    expect(isFinishing({ ...base, state: "stopping", stopRequested: false })).toBe(
      true,
    );
  });
});
