// Этапы запуска и окна Steam, которые агент сообщает оркестратору.
import { describe, expect, it } from "bun:test";
import type { AgentReport } from "@cg/rpc";
import { Deferred, Effect } from "effect";
import { DockerError } from "../../src/DockerClient";
import { commands, failReasons } from "../../src/SessionSupervisor";
import { run, start, streamUrl, stagesOf } from "./harness";

/** Отчёты `SessionStage`, у которых есть поле `dialog` (окно появилось/пропало/сменилось). */
const dialogReportsOf = (reports: ReadonlyArray<AgentReport>) =>
  reports.filter(
    (report) => report._tag === "SessionStage" && "dialog" in report,
  );

describe("SessionSupervisor stages", () => {
  it("start reports computer, then steam after the container starts", () =>
    run((h) =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        h.fake.state.startGate = gate;
        yield* h.supervisor.handle(start);
        yield* h.tick("0 seconds");
        // docker start ещё не вернулся: только `computer`, опроса нет.
        expect(h.fake.state.calls).toContain("start cg-session-s1");
        expect(yield* h.drainAll).toEqual([
          { _tag: "SessionStage", sessionId: "s1", stage: "computer" },
        ]);
        expect(h.fake.state.stageChecks).toBe(0);
        yield* Deferred.succeed(gate, undefined);
        yield* h.tick("0 seconds");
        expect(yield* h.drainAll).toEqual([
          { _tag: "SessionStage", sessionId: "s1", stage: "steam" },
          {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl,
            protected: false,
            sharedKeyboard: false,
          },
        ]);
      }),
    ));

  it("computer is reported before the container is created", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(yield* h.drainAll).toEqual([
            { _tag: "SessionStage", sessionId: "s1", stage: "computer" },
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.dockerStart,
            },
          ]);
        }),
      (fake) => {
        fake.state.failCreate = true;
      },
    ));

  it("stage polling reports each new stage once and stops at visible", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          for (let i = 0; i < 5; i++) yield* h.tick("1 second");
          expect(stagesOf(yield* h.drainAll)).toEqual([
            ["s1", "computer"],
            ["s1", "steam"],
            ["s1", "login"],
            ["s1", "prepare"],
            ["s1", "loading"],
            ["s1", "visible"],
          ]);
          expect(h.fake.state.stageChecks).toBe(6);
          // После `visible` скрипт больше не вызывается.
          yield* h.tick("10 seconds");
          expect(h.fake.state.stageChecks).toBe(6);
          expect(stagesOf(yield* h.drainAll)).toEqual([]);
        }),
      (fake) => {
        fake.state.stages = [
          "steam",
          "login",
          "login",
          "prepare",
          "loading",
          "visible",
        ];
      },
    ));

  it("every stage change is logged with sessionId", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          for (let i = 0; i < 5; i++) yield* h.tick("1 second");
          const stageLogs = h.fake.state.logged.filter((line) =>
            line.includes("Session stage"),
          );
          // Столько же строк, сколько этапов (computer..visible) из теста выше.
          expect(stageLogs).toHaveLength(6);
          for (const line of stageLogs) expect(line).toContain('"s1"');
        }),
      (fake) => {
        fake.state.stages = [
          "steam",
          "login",
          "login",
          "prepare",
          "loading",
          "visible",
        ];
      },
      { minLogLevel: "All" },
    ));

  it("stage polling slows down while the stage stays the same", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          const checksOver = (seconds: number) =>
            Effect.gen(function* () {
              const before = h.fake.state.stageChecks;
              for (let i = 0; i < seconds; i++) yield* h.tick("1 second");
              return h.fake.state.stageChecks - before;
            });
          // Первые 3 минуты на одном этапе — каждую секунду.
          expect(yield* checksOver(60)).toBe(60);
          yield* checksOver(120);
          // Дольше — каждые 10 с: окно игры так и не нашлось, скрипт дорогой.
          expect(yield* checksOver(60)).toBe(6);
          // Новый этап — снова часто.
          h.fake.state.lastStage = "loading";
          yield* checksOver(10);
          expect(stagesOf(yield* h.drainAll).at(-1)).toEqual(["s1", "loading"]);
          expect(yield* checksOver(20)).toBe(20);
        }),
      (fake) => {
        fake.state.lastStage = "prepare";
      },
    ));

  it("stage never goes back", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          yield* h.tick("1 second");
          yield* h.tick("1 second");
          yield* h.tick("1 second");
          expect(stagesOf(yield* h.drainAll)).toEqual([
            ["s1", "computer"],
            ["s1", "steam"],
            ["s1", "prepare"],
            ["s1", "loading"],
          ]);
        }),
      (fake) => {
        fake.state.stages = ["prepare", "login", "loading"];
      },
    ));

  it("stage check failure keeps polling", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          for (let i = 0; i < 4; i++) yield* h.tick("1 second");
          const reports = yield* h.drainAll;
          expect(stagesOf(reports)).toEqual([
            ["s1", "computer"],
            ["s1", "steam"],
            ["s1", "login"],
            ["s1", "prepare"],
          ]);
          expect(reports.map((report) => report._tag)).not.toContain("Failed");
          expect(h.fake.state.stageChecks).toBe(5);
          const warnings = h.fake.state.logged.filter((line) =>
            line.includes("Stage check failed"),
          );
          // Упавший exec, ненулевой код выхода, неизвестный этап.
          expect(warnings).toHaveLength(3);
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
        }),
      (fake) => {
        fake.state.stages = [
          "login",
          new DockerError({ operation: "exec", message: "timeout" }),
          { exitCode: 1 },
          "computer",
          "prepare",
        ];
      },
    ));

  it("gone container stops stage polling without failing the session", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          yield* h.tick("10 seconds");
          // Решать, что контейнера нет, — проверкам Selkies и игры, не опросу этапов.
          expect(h.fake.state.stageChecks).toBe(1);
          expect(
            (yield* h.drainAll).map((report) => report._tag),
          ).not.toContain("Failed");
          expect(
            h.fake.state.logged.filter((line) =>
              line.includes("Stage check failed"),
            ),
          ).toEqual([]);
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
        }),
      (fake) => {
        fake.state.stages = [
          new DockerError({
            operation: "exec",
            status: 409,
            message: "container is not running",
          }),
        ];
      },
    ));

  it("missing stage script stops polling after one warning", async () => {
    // 127 — скрипта нет (старый образ), 126 — он не исполняемый.
    for (const exitCode of [127, 126])
      await run(
        (h) =>
          Effect.gen(function* () {
            yield* h.supervisor.handle(start);
            yield* h.tick("0 seconds");
            for (let i = 0; i < 5; i++) yield* h.tick("1 second");
            expect(h.fake.state.stageChecks).toBe(1);
            const warnings = h.fake.state.logged.filter((line) =>
              line.includes("Stage"),
            );
            expect(warnings).toHaveLength(1);
            expect(stagesOf(yield* h.drainAll)).toEqual([
              ["s1", "computer"],
              ["s1", "steam"],
            ]);
            expect(
              (yield* h.supervisor.snapshot).map((s) => s.sessionId),
            ).toEqual(["s1"]);
          }),
        (fake) => {
          fake.state.stages = [{ exitCode }];
        },
      );
  });

  it("steam session: stage exit 2 is only a failed check, polling goes on", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          for (let i = 0; i < 3; i++) yield* h.tick("1 second");
          const reports = yield* h.drainAll;
          expect(reports.map((report) => report._tag)).not.toContain("Failed");
          expect(stagesOf(reports)).toEqual([
            ["s1", "computer"],
            ["s1", "steam"],
            ["s1", "login"],
          ]);
          expect(h.fake.state.stageChecks).toBe(4);
          expect(
            h.fake.state.logged.filter((line) =>
              line.includes("Stage check failed"),
            ),
          ).toHaveLength(2);
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
        }),
      (fake) => {
        fake.state.stages = [
          "steam",
          { exitCode: 2 },
          { exitCode: 2 },
          "login",
        ];
      },
    ));

  it("game start reports prepare before GameState", () =>
    run((h) =>
      Effect.gen(function* () {
        // Скрипт этапов застрял на `steam` (например, старый образ).
        yield* h.supervisor.handle(start);
        yield* h.tick("0 seconds");
        expect(stagesOf(yield* h.drainAll)).toEqual([
          ["s1", "computer"],
          ["s1", "steam"],
        ]);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        expect(yield* h.drainAll).toEqual([
          { _tag: "SessionStage", sessionId: "s1", stage: "prepare" },
          { _tag: "GameState", sessionId: "s1", running: true },
        ]);
      }),
    ));

  it("game start does not repeat prepare or step back from a later stage", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          yield* h.tick("1 second");
          expect(stagesOf(yield* h.drainAll)).toEqual([
            ["s1", "computer"],
            ["s1", "steam"],
            ["s1", "loading"],
          ]);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          expect(yield* h.drainAll).toEqual([
            { _tag: "GameState", sessionId: "s1", running: true },
          ]);
        }),
      (fake) => {
        fake.state.stages = ["steam", "loading"];
      },
    ));

  it("adopted session resumes stage polling", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          expect(stagesOf(yield* h.drainAll)).toEqual([["a", "loading"]]);
          yield* h.tick("1 second");
          expect(stagesOf(yield* h.drainAll)).toEqual([["a", "visible"]]);
          yield* h.tick("10 seconds");
          expect(h.fake.state.stageChecks).toBe(2);
        }),
      (fake) => {
        fake.state.game = true;
        fake.state.stages = ["loading", "visible"];
        fake.state.existing = [
          {
            name: "cg-session-a",
            labels: {
              "cg.session": "a",
              "cg.slot": "1",
              "cg.app": "1794680",
              "cg.user": "ua",
              "cg.base-version": "3",
            },
            running: true,
          },
        ];
      },
    ));

  it("no stage reports after Stopped", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("1 second");
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          const reports = yield* h.drainAll;
          expect(reports.at(-1)?._tag).toBe("Stopped");
          expect(stagesOf(reports)).toEqual([
            ["s1", "computer"],
            ["s1", "steam"],
            ["s1", "login"],
          ]);
          const checks = h.fake.state.stageChecks;
          h.fake.state.stages = ["prepare", "visible"];
          yield* h.tick("10 seconds");
          expect(h.fake.state.stageChecks).toBe(checks);
          expect(stagesOf(yield* h.drainAll)).toEqual([]);
        }),
      (fake) => {
        fake.state.stages = ["steam", "login"];
      },
    ));

  it("stage command does not match the game process pattern", () => {
    expect(commands.stage(1794680)).toEqual([
      "/usr/local/bin/cg-session-stage",
      "1794680",
    ]);
    const pattern = new RegExp(commands.game(1794680)[2] ?? "");
    expect(pattern.test(commands.stage(1794680).join(" "))).toBe(false);
  });

  it("a dialog title confirmed over 3 polls is reported once, then clears over 3 polls without it", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds"); // computer, steam (direct); poll 1: login + dialog (candidate)
          yield* h.tick("1 second"); // poll 2: login + same dialog (still a candidate)
          expect(dialogReportsOf(yield* h.drainAll)).toEqual([]);
          yield* h.tick("1 second"); // poll 3: login + same dialog → confirmed
          const appeared = yield* h.drainAll;
          expect(dialogReportsOf(appeared)).toEqual([
            {
              _tag: "SessionStage",
              sessionId: "s1",
              stage: "login",
              dialog: "Error - Steam",
            },
          ]);
          expect(
            h.fake.state.logged.filter((line) =>
              line.includes("Steam dialog appeared"),
            ),
          ).toHaveLength(1);
          expect(
            h.fake.state.logged.filter((line) =>
              line.includes('"Error - Steam"'),
            ).length,
          ).toBeGreaterThan(0);

          yield* h.tick("1 second"); // poll 4: login, no dialog line (candidate: none)
          yield* h.tick("1 second"); // poll 5: login, no dialog line
          expect(dialogReportsOf(yield* h.drainAll)).toEqual([]);
          yield* h.tick("1 second"); // poll 6: login, no dialog line again → confirmed gone
          expect(dialogReportsOf(yield* h.drainAll)).toEqual([
            {
              _tag: "SessionStage",
              sessionId: "s1",
              stage: "login",
              dialog: null,
            },
          ]);
          expect(
            h.fake.state.logged.filter((line) =>
              line.includes("Steam dialog gone"),
            ),
          ).toHaveLength(1);
        }),
      (fake) => {
        fake.state.stages = [
          "login\ndialog Error - Steam",
          "login\ndialog Error - Steam",
          "login\ndialog Error - Steam",
          "login",
          "login",
          "login",
        ];
      },
      { minLogLevel: "All" },
    ));

  it("a window set before visible closes with a single SessionStage {stage: visible, dialog: null}", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds"); // poll 1: login + dialog X (candidate)
          yield* h.tick("1 second"); // poll 2: login + dialog X
          yield* h.tick("1 second"); // poll 3: login + dialog X → confirmed
          yield* h.drainAll;
          yield* h.tick("1 second"); // poll 4: visible, no dialog line
          const reports = (yield* h.drainAll).filter(
            (report) => report._tag === "SessionStage",
          );
          expect(reports).toEqual([
            {
              _tag: "SessionStage",
              sessionId: "s1",
              stage: "visible",
              dialog: null,
            },
          ]);
        }),
      (fake) => {
        fake.state.stages = [
          "login\ndialog X",
          "login\ndialog X",
          "login\ndialog X",
          "visible",
        ];
      },
      { minLogLevel: "All" },
    ));

  it("visible always reports dialog: null, even with no dialog ever seen (agent restart loses dialog state)", () =>
    // После перезапуска агента `session.dialog.current` снова `null` — так же,
    // как здесь, когда окно никогда не появлялось. Если оркестратор ещё
    // помнит старый заголовок, явный `dialog: null` на `visible` обязателен:
    // поле не должно быть просто пропущено.
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds"); // computer, steam (direct), poll 1: login, no dialog
          yield* h.drainAll;
          yield* h.tick("1 second"); // poll 2: visible
          const reports = (yield* h.drainAll).filter(
            (report) => report._tag === "SessionStage",
          );
          expect(reports).toEqual([
            {
              _tag: "SessionStage",
              sessionId: "s1",
              stage: "visible",
              dialog: null,
            },
          ]);
        }),
      (fake) => {
        fake.state.stages = ["login", "visible"];
      },
      { minLogLevel: "All" },
    ));

  it("a failed stage check does not change the window state", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds"); // poll 1: login + dialog X (candidate)
          yield* h.tick("1 second"); // poll 2: login + dialog X
          yield* h.tick("1 second"); // poll 3: login + dialog X → confirmed
          yield* h.drainAll;
          yield* h.tick("1 second"); // poll 4: failed check — must not touch the window
          expect(
            (yield* h.drainAll).filter(
              (report) => report._tag === "SessionStage",
            ),
          ).toEqual([]);
          yield* h.tick("1 second"); // poll 5: login, no dialog line (one miss)
          yield* h.tick("1 second"); // poll 6: login, no dialog line (two misses)
          expect(dialogReportsOf(yield* h.drainAll)).toEqual([]);
          yield* h.tick("1 second"); // poll 7: login, no dialog line again → confirmed gone
          expect(dialogReportsOf(yield* h.drainAll)).toEqual([
            {
              _tag: "SessionStage",
              sessionId: "s1",
              stage: "login",
              dialog: null,
            },
          ]);
        }),
      (fake) => {
        fake.state.stages = [
          "login\ndialog X",
          "login\ndialog X",
          "login\ndialog X",
          { exitCode: 1 },
          "login",
          "login",
          "login",
        ];
      },
      { minLogLevel: "All" },
    ));
});
