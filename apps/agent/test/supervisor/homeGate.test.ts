// Образ с воротами дома: контейнер стартует, пока профиль качается, а Steam ждёт файла ворот.
import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Deferred, Effect } from "effect";
import { failReasons } from "../../src/SessionSupervisor";
import {
  AGENT_HOME_GATE_LABEL,
  HOME_GATE_LABEL,
} from "../../src/supervisor/constants";
import {
  bytes,
  callsFrom,
  type Fake,
  removedWithLayers,
  run,
  sessionSpecs,
  start,
} from "./harness";

const profile = { version: 7, objectKey: "profiles/u1/v7.cgp" };
const NAME = "cg-session-s1";

const FACTS =
  "SELKIES_GPU_PRESENT=true\nSELKIES_GPU_ACCELERATED=true\nSELKIES_GPU_DRIVER=nvidia\n";

/** `inspect` нового контейнера (метка образа и метка агента из спеки) и ответ его пробы GPU. */
const gatedImage = (fake: Fake) => {
  fake.state.gpuFacts = FACTS;
  fake.state.inspected[NAME] = {
    name: NAME,
    labels: {
      "cg.session": "s1",
      [HOME_GATE_LABEL]: "1",
      [AGENT_HOME_GATE_LABEL]: "1",
    },
    running: true,
  };
};

const marker = (fake: Fake, id = "s1") =>
  join(fake.state.scratch, id, "home-ready");

describe("home gate: launch", () => {
  it("container starts before the profile arrives, the gate opens after the home is ready", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const storeGate = yield* Deferred.make<void>();
          h.fake.state.storeGate = storeGate;
          yield* h.supervisor.handle({ ...start, profile });
          yield* h.tick("0 seconds");
          // Контейнер уже идёт, профиля ещё нет: ворота закрыты.
          expect(h.fake.state.calls).toContain(`start ${NAME}`);
          expect(h.fake.state.calls).not.toContain(`openGate ${NAME}`);
          expect(h.fake.state.put).toEqual([]);
          expect(existsSync(marker(h.fake))).toBe(false);

          yield* Deferred.succeed(storeGate, undefined);
          yield* h.tick("0 seconds");
          const calls = callsFrom(h.fake, `start ${NAME}`);
          expect(calls.slice(0, 2)).toEqual([
            `start ${NAME}`,
            `putArchive ${NAME} /home/ubuntu`,
          ]);
          // Ворота — после последней записи в дом.
          expect(
            calls.lastIndexOf(`putArchive ${NAME} /home/ubuntu`),
          ).toBeLessThan(calls.indexOf(`openGate ${NAME}`));
          expect(h.fake.state.put[0]?.tar).toEqual(bytes("profile-v7-tar"));
          expect(existsSync(marker(h.fake))).toBe(true);
          // Тома монтирует сам контейнер — помощник не нужен.
          expect(h.fake.state.calls).not.toContain("create cg-s-s1-hold");
          expect((yield* h.drain).map((report) => report._tag)).toEqual([
            "StreamReady",
          ]);
        }),
      gatedImage,
    ));

  it("a profile that cannot be restored removes the running container and never opens the gate", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({
            ...start,
            profile: { version: 2, objectKey: "profiles/u1/missing.cgp" },
          });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.profileRestore,
            },
          ]);
          expect(h.fake.state.calls).not.toContain(`openGate ${NAME}`);
          expect(callsFrom(h.fake, `remove ${NAME}`)).toEqual(
            removedWithLayers("s1").slice(1),
          );
          expect(h.fake.state.commits).toEqual([]);
        }),
      gatedImage,
    ));

  it("a gate that does not open fails the session", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.dockerStart,
            },
          ]);
        }),
      (fake) => {
        gatedImage(fake);
        fake.state.gateExit = 1;
      },
    ));

  it("an image without the gate label gets the whole home before the start", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({ ...start, profile });
          yield* h.tick("0 seconds");
          const { calls } = h.fake.state;
          expect(
            calls.lastIndexOf(`putArchive ${NAME} /home/ubuntu`),
          ).toBeLessThan(calls.indexOf(`start ${NAME}`));
          expect(calls).not.toContain(`openGate ${NAME}`);
        }),
      (fake) => {
        gatedImage(fake);
        fake.state.inspected[NAME] = {
          name: NAME,
          labels: { "cg.session": "s1", [AGENT_HOME_GATE_LABEL]: "1" },
          running: false,
        };
      },
    ));
});

describe("home gate: GPU facts", () => {
  const second = { ...start, sessionId: "s2", slot: 0, udpPort: 59000 };

  it("the first session's answer goes to the next one, which waits for verification", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          yield* h.drain;
          yield* h.supervisor.handle(second);
          yield* h.tick("2 seconds");
          const [first, next] = sessionSpecs(h.fake);
          expect(first?.env.CG_GPU_FACTS).toBeUndefined();
          expect(next?.env.CG_GPU_FACTS).toBe(FACTS.trimEnd());
          // Selkies отвечает, но фоновая проба ещё не подтвердила GPU.
          const ready = (reports: ReadonlyArray<{ readonly _tag: string }>) =>
            reports.filter((report) => report._tag === "StreamReady");
          expect(ready(yield* h.drain)).toEqual([]);
          h.fake.state.logs = "GPU: facts verified\n";
          yield* h.tick("1 second");
          expect(ready(yield* h.drain)).toHaveLength(1);
        }),
      gatedImage,
    ));

  it("a background probe without GPU fails the session and forgets the answer", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          yield* h.drain;
          h.fake.state.logs =
            "GPU: the compositor cannot reach it; found by the background probe\n";
          yield* h.supervisor.handle(second);
          yield* h.tick("1 second");
          expect(yield* h.drain).toContainEqual({
            _tag: "Failed",
            sessionId: "s2",
            reason: failReasons.gpuCapture,
          });
          yield* h.supervisor.handle({ ...second, sessionId: "s3" });
          yield* h.tick("0 seconds");
          const third = sessionSpecs(h.fake).find(
            (spec) => spec.name === "cg-session-s3",
          );
          expect(third).toBeDefined();
          expect(third?.env.CG_GPU_FACTS).toBeUndefined();
        }),
      gatedImage,
    ));

  it("facts that never appear do not hold the gate forever", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(h.fake.state.calls).not.toContain(`openGate ${NAME}`);
          yield* h.tick("6 seconds");
          expect(h.fake.state.calls).toContain(`openGate ${NAME}`);
        }),
      (fake) => {
        gatedImage(fake);
        fake.state.gpuFacts = undefined;
      },
    ));
});

describe("home gate: agent restart", () => {
  const container = (labels: Record<string, string>) => ({
    name: "cg-session-a",
    labels: {
      "cg.session": "a",
      "cg.slot": "1",
      "cg.app": "1794680",
      "cg.user": "ua",
      "cg.base-version": "3",
      ...labels,
    },
    running: true,
  });
  const gated = { [HOME_GATE_LABEL]: "1", [AGENT_HOME_GATE_LABEL]: "1" };

  const prepare =
    (labels: Record<string, string>, ready: boolean) => (fake: Fake) => {
      mkdirSync(join(fake.state.scratch, "a", "client", "upper"), {
        recursive: true,
      });
      if (ready) writeFileSync(marker(fake, "a"), "");
      fake.state.existing = [container(labels)];
    };

  it("a container that never got the profile is removed, its empty home is not saved", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.tick("0 seconds");
          expect(yield* h.supervisor.snapshot).toEqual([]);
          expect(h.fake.state.calls).toContain("remove cg-session-a");
          expect(h.fake.state.commits).toEqual([]);
        }),
      prepare(gated, false),
    ));

  it("StopSession for such a container answers Stopped without a saved profile", () =>
    run((h) =>
      Effect.gen(function* () {
        prepare(gated, false)(h.fake);
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "a" });
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "Stopped",
            sessionId: "a",
            profileSaved: false,
            cloudSynced: false,
          },
        ]);
        expect(h.fake.state.calls).toContain("remove cg-session-a");
        expect(h.fake.state.commits).toEqual([]);
      }),
    ));

  it("a ready home is adopted and its gate is opened again", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["a"]);
          expect(h.fake.state.calls).toContain("openGate cg-session-a");
        }),
      prepare(gated, true),
    ));

  it("a new image started by the previous agent has no marker and is still adopted", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["a"]);
          expect(h.fake.state.calls).not.toContain("remove cg-session-a");
        }),
      prepare({ [HOME_GATE_LABEL]: "1" }, false),
    ));
});
