// Вопрос агенту об окнах сессии и его ответ по `requestId`.
import { describe, expect, it } from "bun:test";
import { type AgentReport, WINDOWS_CAPABILITY } from "@cg/rpc";
import { Effect, Fiber, PubSub } from "effect";
import { TestClock } from "effect/testing";
import { askWindows } from "../../src/agents/windows";
import { type FakeHub, makeFakeHub } from "../support";

const windows = [{ id: "42", title: "Игра", active: true }];

const connect = (fake: FakeHub, capabilities: ReadonlyArray<string>) =>
  fake.infos.set("w1", {
    workerId: "w1",
    publicIp: "203.0.113.9",
    slots: 1,
    udpPortBase: 59000,
    roles: ["worker"],
    capabilities,
  });

const report = (fake: FakeHub, workerId: string, value: AgentReport) =>
  PubSub.publish(fake.hub.events, {
    _tag: "Report",
    workerId,
    report: value,
  });

const run = <A>(body: (fake: FakeHub) => Effect.Effect<A>) => {
  const fake = makeFakeHub();
  connect(fake, [WINDOWS_CAPABILITY]);
  return Effect.runPromise(body(fake).pipe(Effect.provide(TestClock.layer())));
};

/** Вопрос в фоне; возвращает команду, которая ушла агенту. */
const asked = (fake: FakeHub, focus?: string) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      askWindows(fake.hub, "w1", "s1", focus),
    );
    for (let i = 0; i < 20 && fake.sent.length === 0; i++)
      yield* Effect.yieldNow;
    const command = fake.sent[0]?.command;
    if (command?._tag !== "SessionWindows")
      return yield* Effect.die("no SessionWindows command");
    return { fiber, command };
  });

describe("askWindows", () => {
  it("returns the answer to its own request from its own worker", () =>
    run((fake) =>
      Effect.gen(function* () {
        const { fiber, command } = yield* asked(fake, "42");
        expect(command).toMatchObject({ sessionId: "s1", focus: "42" });
        const { requestId } = command;
        const answer = { _tag: "SessionWindows", windows } as const;
        yield* report(fake, "w1", { ...answer, requestId: "x", windows: [] });
        yield* report(fake, "w2", { ...answer, requestId, windows: [] });
        yield* report(fake, "w1", { ...answer, requestId });
        expect(yield* Fiber.join(fiber)).toEqual(windows);
      }),
    ));

  it("null when the agent disconnects or stays silent", () =>
    run((fake) =>
      Effect.gen(function* () {
        const first = yield* asked(fake);
        yield* PubSub.publish(fake.hub.events, {
          _tag: "Disconnected",
          workerId: "w1",
        });
        expect(yield* Fiber.join(first.fiber)).toBeNull();

        fake.sent.length = 0;
        const second = yield* asked(fake);
        yield* TestClock.adjust("12 seconds");
        expect(yield* Fiber.join(second.fiber)).toBeNull();
      }),
    ));

  it("does not send the command to an old agent", () =>
    run((fake) =>
      Effect.gen(function* () {
        connect(fake, []);
        expect(yield* askWindows(fake.hub, "w1", "s1")).toBeNull();
        expect(fake.sent).toEqual([]);
      }),
    ));
});
