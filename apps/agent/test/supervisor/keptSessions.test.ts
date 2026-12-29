// Сессии с несохранённым профилем: остаются на диске, пока место не понадобится другим.
import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { AgentConfig } from "../../src/config";
import { DockerClient } from "../../src/DockerClient";
import { failReasons } from "../../src/SessionSupervisor";
import { makeRoom } from "../../src/supervisor/keptSessions";
import { testConfig } from "../fakes";
import { type Fake, run, sessionSpecs, start, startReady } from "./harness";

const GiB = 1024 ** 3;

/** `kept` — от старых к новым; каждая занимает 5 ГиБ, свободно без них `freeGb`. */
const withKept =
  (kept: ReadonlyArray<string>, freeGb: number) => (fake: Fake) => {
    for (const [index, id] of kept.entries()) {
      const dir = join(fake.state.scratch, id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "profile-unsaved"), "");
      utimesSync(join(dir, "profile-unsaved"), index + 1, index + 1);
    }
    Object.defineProperty(fake.disk, "freeBytes", {
      get: () =>
        (freeGb +
          5 *
            kept.filter((id) =>
              fake.state.calls.includes(`remove cg-session-${id}`),
            ).length) *
        GiB,
    });
  };

const removed = (fake: Fake) =>
  fake.state.calls.filter((call) => call.startsWith("remove cg-session-"));

describe("kept sessions", () => {
  it("the oldest ones make room for a new session, the rest stay", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(removed(h.fake)).toEqual([
            "remove cg-session-old",
            "remove cg-session-mid",
          ]);
          expect(sessionSpecs(h.fake)).toHaveLength(1);
        }),
      withKept(["old", "mid", "new"], 11),
    ));

  it("one that is running is being recovered by hand and is not touched", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(removed(h.fake)).toEqual([]);
          expect((yield* h.drain).at(-1)).toMatchObject({
            _tag: "Failed",
            reason: failReasons.noSpace,
          });
        }),
      (fake) => {
        withKept(["old"], 11)(fake);
        fake.state.inspected["cg-session-old"] = {
          name: "cg-session-old",
          labels: {},
          running: true,
        };
      },
    ));

  it("no room on another disk: removing them would not help, so they stay", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const enough = yield* makeRoom(() => Effect.succeed(0), "/dev").pipe(
            Effect.provideService(
              AgentConfig,
              testConfig({ scratchDir: h.fake.state.scratch }),
            ),
            Effect.provideService(DockerClient, h.fake.docker),
          );
          expect(enough).toBe(false);
          expect(removed(h.fake)).toEqual([]);
        }),
      withKept(["old"], 11),
    ));

  it("nothing is removed while there is room", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(removed(h.fake)).toEqual([]);
        }),
      withKept(["old"], 1000),
    ));

  it("a session whose profile was not saved is marked", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          const marker = join(h.fake.state.scratch, "s1", "profile-unsaved");
          expect(existsSync(marker)).toBe(false);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(existsSync(marker)).toBe(true);
        }),
      (fake) => {
        fake.state.putFail = true;
      },
    ));
});
