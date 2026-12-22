// Список окон сессии и переключение между ними.
import { describe, expect, it } from "bun:test";
import type { AgentCommand } from "@cg/rpc";
import { Effect } from "effect";
import { parseWindows } from "../../src/supervisor/windows";
import { type Harness, run, startReady } from "./harness";

const list = "4194309\t1\tИгра\n6291461\t0\tSteam\n";

const ask = (
  patch: Partial<Extract<AgentCommand, { _tag: "SessionWindows" }>> = {},
) =>
  ({
    _tag: "SessionWindows",
    requestId: "r1",
    sessionId: "s1",
    ...patch,
  }) as const;

const answer = (h: Harness, command = ask()) =>
  Effect.gen(function* () {
    yield* h.supervisor.handle(command);
    yield* h.tick("0 seconds");
    return (yield* h.drain).filter((r) => r._tag === "SessionWindows");
  });

const windowCalls = (h: Harness) =>
  h.fake.state.execCalls
    .filter((cmd) => cmd[0] === "/usr/local/bin/cg-session-windows")
    .map((cmd) => cmd.slice(1).join(" "));

describe("parseWindows", () => {
  it("reads ids, the active mark and titles, skips junk", () => {
    expect(parseWindows(`${list}junk\nabc\t1\tx\n7\t0\t\n`)).toEqual([
      { id: "4194309", title: "Игра", active: true },
      { id: "6291461", title: "Steam", active: false },
      { id: "7", title: "", active: false },
    ]);
  });

  it("limits the title and the number of windows", () => {
    const [long] = parseWindows(`1\t0\t${"я".repeat(500)}\n`);
    expect(long?.title).toBe("я".repeat(120));
    const many = Array.from({ length: 100 }, (_, i) => `${i}\t0\tw`).join("\n");
    expect(parseWindows(many)).toHaveLength(30);
  });
});

describe("SessionSupervisor windows", () => {
  it("answers with the window list", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.windows = { focus: 0, list: 0, stdout: list };
        expect(yield* answer(h)).toEqual([
          {
            _tag: "SessionWindows",
            requestId: "r1",
            windows: [
              { id: "4194309", title: "Игра", active: true },
              { id: "6291461", title: "Steam", active: false },
            ],
          },
        ]);
        expect(windowCalls(h)).toEqual(["list"]);
      }),
    ));

  it("focuses the window first, a closed one is not a failure", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.windows = { focus: 3, list: 0, stdout: list };
        const [report] = yield* answer(h, ask({ focus: "6291461" }));
        expect(windowCalls(h)).toEqual(["focus 6291461", "list"]);
        expect(report?.windows).toHaveLength(2);
      }),
    ));

  it("answers null when focus fails, the script is missing or the session is unknown", () =>
    run((h) =>
      Effect.gen(function* () {
        const failed = [
          { _tag: "SessionWindows" as const, requestId: "r1", windows: null },
        ];
        expect(yield* answer(h)).toEqual(failed);
        yield* startReady(h);
        // Старый образ сессии: скрипта нет.
        expect(yield* answer(h)).toEqual(failed);
        h.fake.state.windows = { focus: 1, list: 0, stdout: list };
        expect(yield* answer(h, ask({ focus: "1" }))).toEqual(failed);
      }),
    ));
});
