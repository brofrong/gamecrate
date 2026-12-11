// Сессия с общей библиотекой: нижние слои из хранилища над локальной библиотекой,
// шаблон префикса после неё не строится.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SharedMount } from "@cg/rpc";
import { Effect, Option, Redacted } from "effect";
import { EGS_PROTON_BUILD } from "../../src/PrefixTemplate";
import { failReasons } from "../../src/SessionSupervisor";
import {
  type Fake,
  callsFrom,
  removedWithLayers,
  run,
  sessionSpecs,
  start,
  until,
} from "./harness";

const BUILD = "proton-10.0-1";

let dir: string;
let library: string;
let shared: string;

const write = (base: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content);
  }
};

/** Локальная библиотека с Proton Experimental и его рантаймом (как в образе диска). */
const localLibrary = () =>
  write(join(library, "steamapps"), {
    "common/Proton - Experimental/version": `${BUILD}\n`,
    "common/Proton - Experimental/proton": "#!/usr/bin/env python3\n",
    "common/Proton - Experimental/toolmanifest.vdf": [
      '"manifest"',
      "{",
      '  "require_tool_appid" "4183110"',
      "}",
      "",
    ].join("\n"),
    "appmanifest_4183110.acf": [
      '"AppState"',
      "{",
      '\t"appid"\t\t"4183110"',
      '\t"installdir"\t\t"SteamLinuxRuntime_4"',
      "}",
      "",
    ].join("\n"),
    "common/SteamLinuxRuntime_4/_v2-entry-point": "#!/bin/sh\n",
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-shared-session-"));
  library = join(dir, "library");
  shared = join(dir, "shared");
  mkdirSync(shared);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const config = () => ({
  libraryDir: library,
  sharedLibraryDir: Option.some(shared),
});

const mount = (protonBuild: string): SharedMount => ({
  version: "games/1794680/12345/steamapps",
  prefix: { path: "games/1794680/12345/prefix", protonBuild },
  runtimes: ["runtimes/1628350/20/steamapps"],
});

const appsLower = (fake: Fake) =>
  fake.state.createdVolumes.find((volume) => volume.name === "cg-s-s1-apps")
    ?.overlay.lower;

describe("shared library session", () => {
  it("shared session mounts version above local library", () => {
    localLibrary();
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({ ...start, shared: mount(BUILD) });
          yield* h.tick("0 seconds");
          expect(appsLower(h.fake)).toEqual([
            join(shared, "games/1794680/12345/steamapps"),
            join(shared, "games/1794680/12345/prefix"),
            join(shared, "runtimes/1628350/20/steamapps"),
            join(library, "steamapps"),
          ]);
          expect(sessionSpecs(h.fake)).toHaveLength(1);
        }),
      () => {},
      { config: config() },
    );
  });

  it("shared session skips a prefix template built with another Proton", () => {
    localLibrary();
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({ ...start, shared: mount("proton-9") });
          yield* h.tick("0 seconds");
          expect(appsLower(h.fake)).toEqual([
            join(shared, "games/1794680/12345/steamapps"),
            join(shared, "runtimes/1628350/20/steamapps"),
            join(library, "steamapps"),
          ]);
        }),
      () => {},
      { config: config() },
    );
  });

  it("shared session with an invalid path is rejected before Docker", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({
            ...start,
            shared: { ...mount(BUILD), version: "../../etc" },
          });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.invalidCommand,
            },
          ]);
          expect(h.fake.state.createdVolumes).toEqual([]);
        }),
      () => {},
      { config: config() },
    ));

  it("shared session without SHARED_LIBRARY_DIR is rejected", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({ ...start, shared: mount(BUILD) });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.invalidCommand,
            },
          ]);
        }),
      () => {},
      { config: { libraryDir: library } },
    ));

  it("shared session skips template after stop", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({ ...start, shared: mount(BUILD) });
          const reports: Array<unknown> = [];
          for (let i = 0; i < 50 && reports.length === 0; i++) {
            yield* h.tick("0 seconds");
            reports.push(...(yield* h.drain));
          }
          expect(reports).toMatchObject([{ _tag: "StreamReady" }]);
          // Proton создал префикс в upper: у обычной сессии это повод строить шаблон.
          mkdirSync(
            join(
              h.fake.state.scratch,
              "s1",
              "apps",
              "upper",
              "compatdata",
              "1794680",
            ),
            { recursive: true },
          );
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual(
            removedWithLayers("s1"),
          );
          expect(h.fake.state.calls).not.toContain("templates.ensure 1794680");
        }),
      () => {},
      { templates: true, config: config() },
    ));

  describe("egs", () => {
    const EGS_APP_ID = 1_800_000_777;
    const egsStart = {
      ...start,
      appId: EGS_APP_ID,
      egs: {
        appName: "epic-mock-game",
        exchangeCode: Redacted.make("code"),
        accountId: "epic-acc-1",
        displayName: "EpicPlayer",
      },
      shared: {
        version: `games/${EGS_APP_ID}/v2/steamapps`,
        prefix: {
          path: `games/${EGS_APP_ID}/v2/prefix`,
          protonBuild: EGS_PROTON_BUILD,
        },
        runtimes: [],
      },
    };

    it("egs shared session finds game in version dir", () => {
      // Локальной копии нет: игра только в папке версии хранилища.
      write(shared, {
        [`games/${EGS_APP_ID}/v2/steamapps/egs/epic-mock-game/.cg-egs/app.json`]:
          "{}",
      });
      return run(
        (h) =>
          Effect.gen(function* () {
            yield* h.supervisor.handle(egsStart);
            yield* until(h, () => sessionSpecs(h.fake).length > 0);
            expect(sessionSpecs(h.fake)).toHaveLength(1);
            expect(appsLower(h.fake)).toEqual([
              join(shared, `games/${EGS_APP_ID}/v2/steamapps`),
              join(shared, `games/${EGS_APP_ID}/v2/prefix`),
              join(library, "steamapps"),
            ]);
            // Дальше фейковый образ без поддержки EGS завалит этап — это не про поиск игры.
            const reasons = (yield* h.drain).flatMap((report) =>
              report._tag === "Failed" ? [report.reason] : [],
            );
            expect(reasons).not.toContain(failReasons.ownGameMissing);
          }),
        () => {},
        { config: config() },
      );
    });

    it("egs shared session fails when the version has no game", () =>
      run(
        (h) =>
          Effect.gen(function* () {
            yield* h.supervisor.handle(egsStart);
            const reports: Array<unknown> = [];
            for (let i = 0; i < 50 && reports.length === 0; i++) {
              yield* h.tick("0 seconds");
              reports.push(...(yield* h.drain));
            }
            expect(reports).toEqual([
              {
                _tag: "Failed",
                sessionId: "s1",
                reason: failReasons.ownGameMissing,
              },
            ]);
            expect(sessionSpecs(h.fake)).toEqual([]);
          }),
        () => {},
        { config: config() },
      ));
  });
});
