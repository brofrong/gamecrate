// Конец сессии: сохранение профиля, уборка контейнера и слоёв, повторы зависшей уборки.
import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentReport } from "@cg/rpc";
import { Effect, References } from "effect";
import { DockerClient } from "../../src/DockerClient";
import { LogSink } from "../../src/logs/LogSink";
import { PROFILE_MAX_BYTES, saveProfile } from "../../src/profile/HomeProfile";
import { ProfileCommitter } from "../../src/profile/ProfileCommitter";
import { ProfileStore } from "../../src/profile/ProfileStore";
import { failReasons } from "../../src/SessionSupervisor";
import { testSteamLogin } from "../fakes";
import {
  bytes,
  makeFake,
  type Fake,
  run,
  callsFrom,
  removedWithLayers,
  unmarked,
  start,
  until,
  startReady,
} from "./harness";

describe("SessionSupervisor", () => {
  it("stop while playing closes the game, waits for the marker, then stops", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        yield* h.drain;
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        expect(h.fake.state.calls).toContain(
          "exec cg-session-s1 /usr/local/bin/cg-game-close 1794680",
        );
        h.fake.state.cloud = 1;
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: true,
            profileSaved: true,
          },
        ]);
      }),
    ));

  it("a game that survives closing is logged, the session still ends", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.closeFails = true;
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        yield* h.drain;
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        yield* h.tick("18 seconds");
        expect((yield* h.drain).map((r) => r._tag)).toContain("Stopped");
        expect(
          h.fake.state.logged.some((line) =>
            line.includes("Closing the game failed"),
          ),
        ).toBe(true);
      }),
    ));

  it("session stopped log carries reason gameExited when the game exits on its own", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          h.fake.state.cloud = 3;
          yield* startReady(h);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          h.fake.state.game = false;
          yield* h.tick("5 seconds");
          yield* h.drain;
          h.fake.state.cloud = 4;
          yield* h.tick("2 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: true,
              profileSaved: true,
            },
          ]);
          const stoppedLog = h.fake.state.logged.find((line) =>
            line.includes("Session stopped"),
          );
          expect(stoppedLog).toContain('"s1"');
          expect(stoppedLog).toContain("gameExited");
        }),
      () => {},
      { minLogLevel: "All" },
    ));

  it("session stopped log carries reason stopRequested after an explicit StopSession", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          yield* h.drain;
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          h.fake.state.cloud = 1;
          yield* h.tick("2 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: true,
              profileSaved: true,
            },
          ]);
          const stoppedLog = h.fake.state.logged.find((line) =>
            line.includes("Session stopped"),
          );
          expect(stoppedLog).toContain('"s1"');
          expect(stoppedLog).toContain("stopRequested");
        }),
      () => {},
      { minLogLevel: "All" },
    ));

  it("stop before the game ever ran stops at once without waiting for the cloud", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: false,
            profileSaved: true,
          },
        ]);
        expect(h.fake.state.calls).toContain("remove cg-session-s1");
      }),
    ));

  it("stop mid-game takes the cloud baseline right before closing the game", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        yield* h.drain;
        // Выгрузка посреди игры, между опросами игры: только база перед закрытием её учтёт.
        h.fake.state.cloud = 1;
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        h.fake.state.cloudUploading = true;
        expect(h.fake.state.calls).toContain(
          "exec cg-session-s1 /usr/local/bin/cg-game-close 1794680",
        );
        yield* h.tick("58 seconds");
        expect((yield* h.drain).filter((r) => r._tag !== "Heartbeat")).toEqual(
          [],
        );
        yield* h.tick("4 seconds");
        expect((yield* h.drain).filter((r) => r._tag !== "Heartbeat")).toEqual([
          {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: false,
            profileSaved: true,
          },
        ]);
      }),
    ));

  for (const failure of ["exit", "docker"] as const)
    it(`failed cloud count (${failure}) is unknown: full wait, cloudSynced false`, () =>
      run((h) =>
        Effect.gen(function* () {
          h.fake.state.cloud = 5;
          h.fake.state.cloudFail = failure;
          yield* startReady(h);
          h.fake.state.game = true;
          yield* h.tick("5 seconds");
          yield* h.drain;
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          // Подсчёт снова работает, но база неизвестна: 5 старых маркеров — не выгрузка.
          h.fake.state.cloudFail = undefined;
          yield* h.tick("2 seconds");
          yield* h.tick("54 seconds");
          expect(
            (yield* h.drain).filter((r) => r._tag !== "Heartbeat"),
          ).toEqual([]);
          expect(h.fake.state.calls).not.toContain("remove cg-session-s1");
          yield* h.tick("6 seconds");
          expect(
            (yield* h.drain).filter((r) => r._tag !== "Heartbeat"),
          ).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: true,
            },
          ]);
        }),
      ));

  it("session commit echoes the putAt of the seed it used", () =>
    run((h) =>
      Effect.gen(function* () {
        const putAt = "2026-10-29T10:00:00.123Z";
        yield* h.supervisor.handle({
          ...start,
          steamLogin: testSteamLogin({ putAt }),
        });
        yield* h.tick("0 seconds");
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        expect(h.fake.state.commits[0]?.steamLoginSeeded).toBe(true);
        expect(h.fake.state.commits[0]?.steamLoginPutAt).toBe(putAt);
      }),
    ));

  it("session commit has no putAt without a seed or its label", () =>
    run((h) =>
      Effect.gen(function* () {
        // Старый оркестратор: вход без метки.
        yield* h.supervisor.handle({ ...start, steamLogin: testSteamLogin() });
        yield* h.tick("0 seconds");
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        // Без посева.
        yield* h.supervisor.handle({ ...start, sessionId: "s2" });
        yield* h.tick("0 seconds");
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s2" });
        yield* h.tick("0 seconds");
        expect(h.fake.state.commits).toHaveLength(2);
        for (const commit of h.fake.state.commits)
          expect("steamLoginPutAt" in commit).toBe(false);
      }),
    ));

  it("stop saves profile then removes container and layers", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle({
          ...start,
          profile: { version: 7, objectKey: "profiles/u1/v7.cgp" },
        });
        yield* h.tick("0 seconds");
        yield* h.drain;
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        expect(
          callsFrom(
            h.fake,
            "exec cg-session-s1 /usr/local/bin/cg-steam-shutdown",
          ),
        ).toEqual([
          "exec cg-session-s1 /usr/local/bin/cg-steam-shutdown",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          // Коллекции Steam.
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "exec cg-session-s1 /usr/local/bin/cg-profile-pack --gzip",
          "archiveSize cg-session-s1 /tmp/cg-profile.tar",
          "getArchive cg-session-s1 /tmp/cg-profile.tar",
          "store.put u1",
          "commit profiles/u1/new.cgp",
          ...removedWithLayers("s1"),
        ]);
        expect(h.fake.state.uploaded).toEqual([
          { userId: "u1", tar: bytes("session-home-tar") },
        ]);
        expect(h.fake.state.commits).toEqual([
          {
            userId: "u1",
            baseVersion: 7,
            objectKey: "profiles/u1/new.cgp",
            sizeBytes: bytes("session-home-tar").length + 32,
            steamLoginSeeded: false,
          },
        ]);
        expect(yield* h.drain).toEqual([
          {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: false,
            profileSaved: true,
          },
        ]);
      }),
    ));

  it("session cleanup flushes tails before docker remove", () => {
    const sink = LogSink.make();
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          // Строка появляется в выводе контейнера уже после запуска, пока
          // сессия ещё жива — `finish` должен забрать и её, не только то, что
          // отдал `follow` до этого момента.
          h.fake.state.containerLogLines = [
            {
              stream: "stdout",
              at: new Date().toISOString(),
              text: "late output",
            },
          ];
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* until(h, () =>
            h.fake.state.calls.includes("remove cg-session-s1"),
          );
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: true,
            },
          ]);

          const calls = h.fake.state.calls;
          const removeAt = calls.indexOf("remove cg-session-s1");
          const logLinesAt = calls.indexOf(
            "logLines cg-session-s1 follow=false",
          );
          expect(removeAt).toBeGreaterThan(-1);
          expect(logLinesAt).toBeGreaterThan(-1);
          expect(logLinesAt).toBeLessThan(removeAt);

          const containerLines = sink
            .take(100)
            .filter((line) => line.source === "container");
          expect(containerLines.map((line) => line.message)).toContain(
            "late output",
          );
        }),
      () => {},
      { logSink: sink },
    );
  });

  it("profile-unsaved session (stop, not remove) still flushes tails before docker stop (Issue #2, cleanupOnce stop gap)", () => {
    const sink = LogSink.make();
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          const logsDir = join(
            h.fake.state.scratch,
            "s1",
            "client",
            "upper",
            "logs",
          );
          mkdirSync(logsDir, { recursive: true });
          writeFileSync(
            join(logsDir, "content_log.txt"),
            "late steam line before stop\n",
          );
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* until(h, () =>
            h.fake.state.calls.includes("stop cg-session-s1 15"),
          );
          yield* h.drain;

          // Профиль не сохранён (commit отклонён) — settle идёт в режиме
          // "stop", не "remove". Ловит cleanupOnce, который в этом режиме только
          // останавливает контейнер без `logLines` (дочитки вывода перед остановкой).
          const calls = h.fake.state.calls;
          const stopAt = calls.indexOf("stop cg-session-s1 15");
          const logLinesAt = calls.indexOf(
            "logLines cg-session-s1 follow=false",
          );
          expect(stopAt).toBeGreaterThan(-1);
          expect(logLinesAt).toBeGreaterThan(-1);
          expect(logLinesAt).toBeLessThan(stopAt);

          const steamLines = sink
            .take(100)
            .filter((line) => line.source === "steam");
          expect(steamLines.map((line) => line.message)).toContain(
            "late steam line before stop",
          );
        }),
      (fake) => {
        fake.state.commit = "reject";
      },
      { logSink: sink },
    );
  });

  it("session that had a prefix asks for a template after its container is removed", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          // Proton создал префикс игры в upper слоя apps сессии.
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
          expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual([
            ...removedWithLayers("s1"),
            "templates.ensure 1794680",
          ]);
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: true,
            },
          ]);
        }),
      () => {},
      { templates: true },
    ));

  it("session without a prefix in its upper does not ask for a template", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual(
            removedWithLayers("s1"),
          );
          expect(h.fake.state.calls).not.toContain("templates.ensure 1794680");
        }),
      () => {},
      { templates: true },
    ));

  it("profile-unsaved session does not ask for a template", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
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
          expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual([
            "stop cg-session-s1 15",
            ...unmarked("s1"),
          ]);
          expect(h.fake.state.calls).not.toContain("templates.ensure 1794680");
        }),
      (fake) => {
        fake.state.commit = "reject";
      },
      { templates: true },
    ));

  it("rejected commit deletes uploaded object and keeps the container like profile-unsaved", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          // Профиля не было: база null.
          expect(h.fake.state.commits[0]?.baseVersion).toBeNull();
          // Объект удалён, контейнер только остановлен: его дом — единственная
          // копия прогресса этой сессии.
          expect(callsFrom(h.fake, "commit profiles/u1/new.cgp")).toEqual([
            "commit profiles/u1/new.cgp",
            "store.remove profiles/u1/new.cgp",
            "stop cg-session-s1 15",
            ...unmarked("s1"),
          ]);
          const calls = h.fake.state.calls;
          expect(calls).not.toContain("remove cg-session-s1");
          expect(calls).not.toContain("removeVolume cg-s-s1-client");
          expect(existsSync(join(h.fake.state.scratch, "s1"))).toBe(true);
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: false,
            },
          ]);
        }),
      (fake) => {
        fake.state.commit = "reject";
      },
    ));

  for (const failure of ["upload", "pack", "commit"] as const)
    it(`profile ${failure} failure keeps container`, () =>
      run(
        (h) =>
          Effect.gen(function* () {
            yield* startReady(h);
            yield* h.supervisor.handle({
              _tag: "StopSession",
              sessionId: "s1",
            });
            yield* h.tick("0 seconds");
            const calls = h.fake.state.calls;
            // Слои остаются, но с них снята метка volatile: `docker start` по
            // README смонтирует их снова.
            expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual([
              "stop cg-session-s1 15",
              ...unmarked("s1"),
            ]);
            expect(calls).not.toContain("remove cg-session-s1");
            expect(calls).not.toContain("removeVolume cg-s-s1-client");
            expect(calls).not.toContain("removeVolume cg-s-s1-apps");
            expect(calls).not.toContain("create cg-s-s1-cleanup");
            expect(existsSync(join(h.fake.state.scratch, "s1"))).toBe(true);
            expect(yield* h.drain).toEqual([
              {
                _tag: "Stopped",
                sessionId: "s1",
                cloudSynced: false,
                profileSaved: false,
              },
            ]);
            expect(yield* h.supervisor.snapshot).toEqual([]);
          }),
        (fake) => {
          if (failure === "upload") fake.state.putFail = true;
          if (failure === "pack") fake.state.packExit = 2;
          if (failure === "commit") fake.state.commit = "fail";
        },
      ));

  it("profile archive over 1 GiB is not loaded: container kept, profileSaved false", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          const calls = h.fake.state.calls;
          expect(
            callsFrom(
              h.fake,
              "exec cg-session-s1 /usr/local/bin/cg-profile-pack --gzip",
            ),
          ).toEqual([
            "exec cg-session-s1 /usr/local/bin/cg-profile-pack --gzip",
            "archiveSize cg-session-s1 /tmp/cg-profile.tar",
            "exec cg-session-s1 /usr/local/bin/cg-profile-pack --top",
            "stop cg-session-s1 15",
            ...unmarked("s1"),
          ]);
          expect(calls).not.toContain(
            "getArchive cg-session-s1 /tmp/cg-profile.tar",
          );
          expect(calls).not.toContain("store.put u1");
          expect(calls).not.toContain("remove cg-session-s1");
          expect(existsSync(join(h.fake.state.scratch, "s1"))).toBe(true);
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: false,
            },
          ]);
        }),
      (fake) => {
        fake.state.packedSize = PROFILE_MAX_BYTES + 1;
      },
    ));

  it("failure after stream ready unmarks kept layers", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.gone = true;
        yield* h.tick("5 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "Failed",
            sessionId: "s1",
            reason: failReasons.containerGone,
          },
        ]);
        expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual([
          "stop cg-session-s1 15",
          ...unmarked("s1"),
        ]);
        expect(h.fake.state.calls).not.toContain("remove cg-session-s1");
        const helper = h.fake.state.created.find(
          (spec) => spec.name === "cg-s-s1-unmark",
        );
        expect(helper?.user).toBe("0");
        expect(helper?.entrypoint?.slice(-2)).toEqual([
          join(h.fake.state.scratch, "s1/client/work/work/incompat"),
          join(h.fake.state.scratch, "s1/apps/work/work/incompat"),
        ]);
      }),
    ));

  it("failed unmark keeps the container and still reports Stopped", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: false,
            },
          ]);
          expect(h.fake.state.calls).toContain("wait cg-s-s1-unmark");
          expect(h.fake.state.calls).not.toContain("remove cg-session-s1");
          expect(h.fake.state.logged.join("\n")).toContain(
            "Unmarking kept session layers failed",
          );
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => {
        fake.state.putFail = true;
        fake.state.helperExit["cg-s-s1-unmark"] = 1;
      },
    ));

  it("profile archive of exactly 1 GiB is still saved", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(h.fake.state.calls).toContain("store.put u1");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: true,
            },
          ]);
        }),
      (fake) => {
        fake.state.packedSize = PROFILE_MAX_BYTES;
      },
    ));

  it("saveProfile names the archive size when it is over the limit", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fake = makeFake();
        fake.state.packedSize = 1100 * 1024 * 1024;
        const error = yield* Effect.flip(
          saveProfile({
            container: "cg-session-s1",
            userId: "u1",
            baseVersion: 7,
            steamLoginSeeded: false,
          }).pipe(
            Effect.provideService(DockerClient, fake.docker),
            Effect.provideService(ProfileStore, fake.store),
            Effect.provideService(ProfileCommitter, fake.committer),
          ),
        );
        expect(error.stage).toBe("size");
        expect(error.message).toContain("1153433600 bytes");
        expect(error.message).toContain("1100 MiB");
        expect(error.message).toContain("limit 1024 MiB");
      }).pipe(Effect.provideService(References.MinimumLogLevel, "None")),
    ));

  it("oversize error lists largest directories", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fake = makeFake();
        fake.state.packedSize = 1100 * 1024 * 1024;
        fake.state.packTop = "300\t.local/share/Steam/userdata/1/892970\n";
        const error = yield* Effect.flip(
          saveProfile({
            container: "cg-session-s1",
            userId: "u1",
            baseVersion: 7,
            steamLoginSeeded: false,
          }).pipe(
            Effect.provideService(DockerClient, fake.docker),
            Effect.provideService(ProfileStore, fake.store),
            Effect.provideService(ProfileCommitter, fake.committer),
          ),
        );
        expect(error.stage).toBe("size");
        expect(error.message).toContain(
          "largest: 300 MiB .local/share/Steam/userdata/1/892970",
        );
      }).pipe(Effect.provideService(References.MinimumLogLevel, "None")),
    ));

  it("oversize error without --top output keeps the base message", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fake = makeFake();
        fake.state.packedSize = 1100 * 1024 * 1024;
        fake.state.packTopFail = true;
        const error = yield* Effect.flip(
          saveProfile({
            container: "cg-session-s1",
            userId: "u1",
            baseVersion: 7,
            steamLoginSeeded: false,
          }).pipe(
            Effect.provideService(DockerClient, fake.docker),
            Effect.provideService(ProfileStore, fake.store),
            Effect.provideService(ProfileCommitter, fake.committer),
          ),
        );
        expect(error.stage).toBe("size");
        expect(error.message).not.toContain("largest");
      }).pipe(Effect.provideService(References.MinimumLogLevel, "None")),
    ));
});

/** Отчёты без `Heartbeat`. */
const withoutHeartbeats = (reports: ReadonlyArray<AgentReport>) =>
  reports.filter((report) => report._tag !== "Heartbeat");

/** Остановленный или запущенный контейнер `s9` прошлого запуска агента с меткой `profile-saved`. */
const savedProfileContainer = (fake: Fake, running: boolean) => {
  mkdirSync(join(fake.state.scratch, "s9", "client", "upper"), {
    recursive: true,
  });
  writeFileSync(join(fake.state.scratch, "s9", "profile-saved"), "");
  fake.state.existing = [
    {
      name: "cg-session-s9",
      labels: {
        "cg.session": "s9",
        "cg.user": "u1",
        "cg.base-version": "7",
        "cg.slot": "1",
        "cg.app": "1794680",
      },
      running,
    },
  ];
};

describe("stuck container", () => {
  it("hung stop after a saved profile: Stopped with cleanupPending, kill and remove retried every 30 s", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({
            ...start,
            profile: { version: 7, objectKey: "profiles/u1/v7.cgp" },
          });
          yield* h.tick("0 seconds");
          yield* h.drain;
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: true,
              cleanupPending: true,
            },
          ]);
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
          expect(
            existsSync(join(h.fake.state.scratch, "s1", "profile-saved")),
          ).toBe(true);
          // Слот держится: heartbeat называет сессию.
          yield* h.tick("30 seconds");
          expect(yield* h.drain).toEqual([
            { _tag: "Heartbeat", sessionIds: ["s1"] },
          ]);
          yield* h.tick("30 seconds");
          expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual([
            "stop cg-session-s1 15",
            "remove cg-session-s1",
            "remove cg-session-s1",
            ...removedWithLayers("s1").slice(1),
          ]);
          expect(yield* h.supervisor.snapshot).toEqual([]);
          expect(withoutHeartbeats(yield* h.drain)).toEqual([]);
          yield* h.tick("30 seconds");
          expect(yield* h.drain).toEqual([
            { _tag: "Heartbeat", sessionIds: [] },
          ]);
        }),
      (fake) => {
        fake.state.stopFails = 1;
        fake.state.removeFails = 2;
      },
    ));

  it("layer cleanup failure keeps the session until the layers are gone", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: true,
              cleanupPending: true,
            },
          ]);
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
          yield* h.tick("30 seconds");
          expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual([
            "stop cg-session-s1 15",
            "remove cg-session-s1",
            "removeVolume cg-s-s1-client",
            ...removedWithLayers("s1").slice(1),
          ]);
          expect(yield* h.supervisor.snapshot).toEqual([]);
          expect(withoutHeartbeats(yield* h.drain)).toEqual([]);
        }),
      (fake) => {
        fake.state.removeVolumeFails = 1;
      },
    ));

  it("stuck container is given up after 60 minutes but keeps the slot and is retried every 5 minutes", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: true,
              cleanupPending: true,
            },
          ]);
          yield* h.tick("59 minutes");
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
          expect(h.fake.state.logged.join("\n")).not.toContain(
            "session-container-stuck",
          );
          yield* h.tick("1 minute");
          // Сдались: лог, но слот держится — сессия в snapshot и heartbeat.
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
          expect(h.fake.state.logged.join("\n")).toContain(
            "session-container-stuck",
          );
          expect(h.fake.state.logged.join("\n")).toContain(
            "Session container cleanup failed, retrying",
          );
          // Слои занятого контейнера не трогаются.
          expect(h.fake.state.calls).not.toContain(
            "removeVolume cg-s-s1-client",
          );
          expect(withoutHeartbeats(yield* h.drain)).toEqual([]);
          const removes = () =>
            h.fake.state.calls.filter((call) => call === "remove cg-session-s1")
              .length;
          const before = removes();
          // Дальше попытки раз в 5 минут.
          yield* h.tick("4 minutes");
          expect(removes()).toBe(before);
          yield* h.tick("1 minute");
          expect(removes()).toBe(before + 1);
          yield* h.tick("5 minutes");
          expect(removes()).toBe(before + 2);
          expect(
            h.fake.state.logged.filter((line) =>
              line.includes("session-container-stuck"),
            ),
          ).toHaveLength(1);
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
          expect(yield* h.drain).toContainEqual({
            _tag: "Heartbeat",
            sessionIds: ["s1"],
          });
          // Контейнер наконец убрался — сессия уходит, слот выпускается.
          h.fake.state.removeFails = 0;
          yield* h.tick("5 minutes");
          expect(removes()).toBe(before + 3);
          expect(h.fake.state.calls).toContain("removeVolume cg-s-s1-client");
          expect(yield* h.supervisor.snapshot).toEqual([]);
          expect(withoutHeartbeats(yield* h.drain)).toEqual([]);
          yield* h.tick("30 seconds");
          expect(yield* h.drain).toEqual([
            { _tag: "Heartbeat", sessionIds: [] },
          ]);
        }),
      (fake) => {
        fake.state.removeFails = Number.POSITIVE_INFINITY;
      },
    ));

  it("profile-unsaved session with a hung stop retries stop only and never removes", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s1",
              cloudSynced: false,
              profileSaved: false,
              cleanupPending: true,
            },
          ]);
          expect(
            existsSync(join(h.fake.state.scratch, "s1", "profile-saved")),
          ).toBe(false);
          yield* h.tick("60 seconds");
          expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual([
            "stop cg-session-s1 15",
            "stop cg-session-s1 15",
            "stop cg-session-s1 15",
            ...unmarked("s1"),
          ]);
          expect(h.fake.state.calls).not.toContain("remove cg-session-s1");
          expect(yield* h.supervisor.snapshot).toEqual([]);
          expect(withoutHeartbeats(yield* h.drain)).toEqual([]);
        }),
      (fake) => {
        fake.state.putFail = true;
        fake.state.stopFails = 2;
      },
    ));

  it("failed session whose container cannot be removed reports Failed with cleanupPending", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("118 seconds");
          expect(withoutHeartbeats(yield* h.drain)).toEqual([]);
          yield* h.tick("4 seconds");
          expect(withoutHeartbeats(yield* h.drain)).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.streamTimeout,
              cleanupPending: true,
            },
          ]);
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
          yield* h.tick("30 seconds");
          expect(callsFrom(h.fake, "remove cg-session-s1")).toEqual([
            "remove cg-session-s1",
            ...removedWithLayers("s1").slice(1),
          ]);
          expect(yield* h.supervisor.snapshot).toEqual([]);
          expect(withoutHeartbeats(yield* h.drain)).toEqual([]);
        }),
      (fake) => {
        fake.state.selkies = false;
        fake.state.removeFails = 1;
      },
    ));

  it("prefix template is checked only after a retried remove succeeds", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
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
          expect(h.fake.state.calls).not.toContain("templates.ensure 1794680");
          yield* h.tick("30 seconds");
          expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual([
            "stop cg-session-s1 15",
            "remove cg-session-s1",
            ...removedWithLayers("s1").slice(1),
            "templates.ensure 1794680",
          ]);
        }),
      (fake) => {
        fake.state.removeFails = 1;
      },
      { templates: true },
    ));

  it("agent start removes a stopped session container whose profile was saved", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          // Профиль уже сохранён: контейнер не останавливается, а удаляется сразу.
          expect(callsFrom(h.fake, "remove cg-session-s9")).toEqual(
            removedWithLayers("s9").slice(1),
          );
          expect(h.fake.state.calls).not.toContain("stop cg-session-s9 15");
          expect(h.fake.state.calls).not.toContain("create cg-s-s9-unmark");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s9",
              cloudSynced: false,
              profileSaved: true,
            },
          ]);
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => savedProfileContainer(fake, false),
    ));

  it("agent start removes a running session container whose profile was saved", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          expect(callsFrom(h.fake, "remove cg-session-s9")).toEqual(
            removedWithLayers("s9").slice(1),
          );
          // Профиль второй раз не снимается.
          expect(h.fake.state.calls).not.toContain(
            "exec cg-session-s9 /usr/local/bin/cg-profile-pack --gzip",
          );
          expect(h.fake.state.commits).toEqual([]);
          expect(h.fake.state.calls).not.toContain("create cg-s-s9-unmark");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s9",
              cloudSynced: false,
              profileSaved: true,
            },
          ]);
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => savedProfileContainer(fake, true),
    ));

  it("stop of an unknown session whose profile was saved removes it without packing again", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s9" });
          yield* h.tick("0 seconds");
          expect(callsFrom(h.fake, "remove cg-session-s9")).toEqual(
            removedWithLayers("s9").slice(1),
          );
          expect(h.fake.state.calls).not.toContain(
            "exec cg-session-s9 /usr/local/bin/cg-profile-pack --gzip",
          );
          expect(h.fake.state.calls).not.toContain("stop cg-session-s9 15");
          expect(h.fake.state.commits).toEqual([]);
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s9",
              cloudSynced: false,
              profileSaved: true,
            },
          ]);
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => {
        // Не в списке при старте (adopt его не видит) — только `inspect` по имени.
        savedProfileContainer(fake, true);
        const [container] = fake.state.existing;
        fake.state.existing = [];
        if (container !== undefined)
          fake.state.inspected["cg-session-s9"] = container;
      },
    ));

  it("two close stops of an unknown session whose profile was saved settle it once", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s9" });
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s9" });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "s9",
              cloudSynced: false,
              profileSaved: true,
              cleanupPending: true,
            },
          ]);
          yield* h.tick("30 seconds");
          expect(
            h.fake.state.calls.filter(
              (call) => call === "remove cg-session-s9",
            ),
          ).toHaveLength(2);
          expect(withoutHeartbeats(yield* h.drain)).toEqual([]);
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => {
        savedProfileContainer(fake, true);
        const [container] = fake.state.existing;
        fake.state.existing = [];
        if (container !== undefined)
          fake.state.inspected["cg-session-s9"] = container;
        fake.state.removeFails = 1;
      },
    ));
});
