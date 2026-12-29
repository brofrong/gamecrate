// Наблюдение за идущей игрой: процесс, выгрузка облака, посеянный вход, конец игры.
import { describe, expect, it } from "bun:test";
import { Deferred, Effect } from "effect";
import {
  commands,
  failReasons,
  parseGameExit,
} from "../../src/SessionSupervisor";
import { CONNECTION_LOG } from "../../src/steam/connectionLog";
import { testSteamLogin } from "../fakes";
import { findTarEntry } from "../tar";
import {
  LOGGED_ON,
  WAITING_FOR_CREDENTIALS,
  run,
  callsFrom,
  removedWithLayers,
  start,
  streamUrl,
  startReady,
  loginUsers,
} from "./harness";

describe("SessionSupervisor", () => {
  it("reports GameState on pgrep changes only", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        yield* h.tick("5 seconds");
        yield* h.tick("5 seconds");
        expect(yield* h.drain).toEqual([]);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        expect(yield* h.drain).toEqual([
          { _tag: "GameState", sessionId: "s1", running: true },
        ]);
        yield* h.tick("5 seconds");
        yield* h.tick("5 seconds");
        expect(yield* h.drain).toEqual([]);
        expect((yield* h.supervisor.snapshot)[0]?.gameRunning).toBe(true);
      }),
    ));

  it("game exit waits for cloud marker then removes container", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.cloud = 3;
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        yield* h.tick("5 seconds");
        expect(yield* h.drain).toEqual([
          { _tag: "GameState", sessionId: "s1", running: true },
          {
            _tag: "GameState",
            sessionId: "s1",
            running: false,
            end: "unknown",
          },
        ]);
        yield* h.tick("10 seconds");
        expect(yield* h.drain).toEqual([]);
        expect(h.fake.state.calls).not.toContain("stop cg-session-s1 15");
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
        expect(callsFrom(h.fake, "stop cg-session-s1 15")).toEqual(
          removedWithLayers("s1"),
        );
        expect(yield* h.supervisor.snapshot).toEqual([]);
      }),
    ));

  const stopped = (cloudSynced: boolean) => ({
    _tag: "Stopped" as const,
    sessionId: "s1",
    cloudSynced,
    profileSaved: true,
  });

  it("nothing to upload is a finished sync, not a minute of waiting", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.cloudResult = "Upload complete in build list";
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        h.fake.state.cloud = 1;
        yield* h.tick("5 seconds");
        yield* h.tick("2 seconds");
        expect((yield* h.drain).at(-1)).toEqual(stopped(true));
      }),
    ));

  it("a failed upload is waited for until Steam repeats it", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.cloudResult = "Upload complete, result Timeout";
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        h.fake.state.cloud = 1;
        yield* h.tick("5 seconds");
        yield* h.drain;
        yield* h.tick("30 seconds");
        expect((yield* h.drain).map((r) => r._tag)).not.toContain("Stopped");
        h.fake.state.cloudResult = "Upload complete, result OK";
        yield* h.tick("2 seconds");
        expect((yield* h.drain).at(-1)).toEqual(stopped(true));
      }),
    ));

  it("Steam that never starts the final sync is not waited for a minute", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        yield* h.tick("5 seconds");
        yield* h.drain;
        yield* h.tick("10 seconds");
        expect((yield* h.drain).map((r) => r._tag)).not.toContain("Stopped");
        yield* h.tick("8 seconds");
        expect((yield* h.drain).at(-1)).toEqual(stopped(false));
      }),
    ));

  it("cloud marker timeout still stops with cloudSynced false", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        h.fake.state.cloudUploading = true;
        h.fake.state.game = false;
        yield* h.tick("5 seconds");
        yield* h.drain;
        yield* h.tick("56 seconds");
        expect(h.fake.state.calls).not.toContain("remove cg-session-s1");
        yield* h.tick("6 seconds");
        expect((yield* h.drain).filter((r) => r._tag !== "Heartbeat")).toEqual([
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

  it("container that disappears mid-game reports Failed", () =>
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
        // Upper-слои с игрой этой сессии не теряются: контейнер и тома остаются.
        expect(h.fake.state.calls).toContain("stop cg-session-s1 15");
        expect(h.fake.state.calls).not.toContain("remove cg-session-s1");
        expect(h.fake.state.calls).not.toContain("removeVolume cg-s-s1-client");
      }),
    ));

  it("stop right while the game start is being recorded still closes the game and waits for the cloud", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        const gate = yield* Deferred.make<void>();
        h.fake.state.cloudGate = gate;
        h.fake.state.game = true;
        // pgrep видит игру, база облака ещё считается (grep ждёт gate) — и тут StopSession.
        yield* h.tick("5 seconds");
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        yield* Deferred.succeed(gate, undefined);
        yield* h.tick("0 seconds");
        expect(h.fake.state.calls).toContain(
          "exec cg-session-s1 /usr/local/bin/cg-game-close 1794680",
        );
        expect(h.fake.state.calls).not.toContain("remove cg-session-s1");
        h.fake.state.cloud = 1;
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          { _tag: "GameState", sessionId: "s1", running: true },
          {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: true,
            profileSaved: true,
          },
        ]);
      }),
    ));

  it("pgrep exit codes other than 0 and 1 keep the previous game state", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        yield* h.drain;
        for (const code of [2, 3, 126, 127, -1]) {
          h.fake.state.pgrepExit = code;
          yield* h.tick("5 seconds");
        }
        expect((yield* h.drain).filter((r) => r._tag !== "Heartbeat")).toEqual(
          [],
        );
        expect(h.fake.state.calls).not.toContain("stop cg-session-s1 15");
        expect((yield* h.supervisor.snapshot)[0]?.gameRunning).toBe(true);
        h.fake.state.pgrepExit = 1;
        yield* h.tick("5 seconds");
        expect((yield* h.drain).filter((r) => r._tag !== "Heartbeat")).toEqual([
          {
            _tag: "GameState",
            sessionId: "s1",
            running: false,
            end: "unknown",
          },
        ]);
      }),
    ));

  it("game process pattern is anchored after the appId", () => {
    expect(commands.game(10)).toEqual(["pgrep", "-f", "AppId=10( [^I]|$)"]);
    expect(commands.closeGame(10)).toEqual([
      "/usr/local/bin/cg-game-close",
      "10",
    ]);
    // Тот же шаблон в ERE (procps) и в JS RegExp: проверяем на типичных строках.
    const pattern = new RegExp(commands.game(10)[2] ?? "");
    expect(pattern.test("reaper SteamLaunch AppId=10 -- /g/b.exe")).toBe(true);
    expect(pattern.test("steam-launch-wrapper -- x AppId=10")).toBe(true);
    expect(pattern.test("reaper SteamLaunch AppId=105 -- /g/a.exe")).toBe(
      false,
    );
    expect(
      pattern.test("reaper SteamLaunch AppId=10 Install=1 -- /p/proton run"),
    ).toBe(false);
  });

  it("cloud upload during play is not taken for the final sync on game exit", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        // Steam выгрузил облако посреди игры (или при запуске) — это не итоговая выгрузка.
        h.fake.state.cloud = 1;
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        yield* h.tick("5 seconds");
        expect(yield* h.drain).toEqual([
          { _tag: "GameState", sessionId: "s1", running: true },
          {
            _tag: "GameState",
            sessionId: "s1",
            running: false,
            end: "unknown",
          },
        ]);
        yield* h.tick("10 seconds");
        expect((yield* h.drain).filter((r) => r._tag !== "Heartbeat")).toEqual(
          [],
        );
        expect(h.fake.state.calls).not.toContain("stop cg-session-s1 15");
        // Итоговая выгрузка после выхода — маркер вырос относительно последнего опроса.
        h.fake.state.cloud = 2;
        yield* h.tick("2 seconds");
        expect((yield* h.drain).filter((r) => r._tag !== "Heartbeat")).toEqual([
          {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: true,
            profileSaved: true,
          },
        ]);
      }),
    ));

  it("seeded session warns when Steam does not accept the login", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({
            ...start,
            steamLogin: testSteamLogin(),
          });
          yield* h.tick("0 seconds");
          expect(h.fake.state.calls).toContain(
            `archiveSize cg-session-s1 ${CONNECTION_LOG}`,
          );
          // Клиент попытался войти, `'OK'` нет; таймаут — от попытки.
          h.fake.state.connectionLog += WAITING_FOR_CREDENTIALS;
          yield* h.tick("2 seconds");
          yield* h.tick("88 seconds");
          const warnings = () =>
            h.fake.state.logged.filter((line) =>
              line.includes("Seeded Steam login was not accepted"),
            );
          expect(warnings()).toEqual([]);
          yield* h.tick("2 seconds");
          expect(warnings()).toHaveLength(1);
          const [warning] = warnings();
          expect(warning).toContain("Warn");
          expect(warning).toContain('"sessionId":"s1"');
          expect(warning).toContain('"appId":1794680');
          expect(warning).not.toContain("test-account");
          expect(warning).not.toContain("test-refresh-token");
          // Сессия идёт как шла: без сбоя и остановки.
          const reports = (yield* h.drain).filter(
            (report) => report._tag !== "Heartbeat",
          );
          expect(reports).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: false,
              sharedKeyboard: false,
            },
          ]);
          expect(h.fake.state.calls).not.toContain("stop cg-session-s1 15");
          yield* h.tick("10 minutes");
          expect(warnings()).toHaveLength(1);
        }),
      (fake) => {
        // `'OK'` шаблона клиента до старта контейнера не считается.
        fake.state.connectionLog = LOGGED_ON;
      },
    ));

  it("seeded session does not warn after OK", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle({ ...start, steamLogin: testSteamLogin() });
        yield* h.tick("0 seconds");
        h.fake.state.connectionLog +=
          "[2026-10-26 12:35:36] [Logged Off, 4, 0] [U:1:1] LogOn() called; " +
          "not connected yet, scheduling connection.\n";
        yield* h.tick("2 seconds");
        yield* h.tick("30 seconds");
        h.fake.state.connectionLog +=
          "[2026-10-26 12:36:06] RecvMsgClientLogOnResponse() : [U:1:1] 'OK'\n";
        yield* h.tick("2 seconds");
        yield* h.tick("15 minutes");
        expect(h.fake.state.logged.join("\n")).not.toContain(
          "Seeded Steam login was not accepted",
        );
      }),
    ));

  it("repeated connection log read failures warn only once per watch", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({
            ...start,
            steamLogin: testSteamLogin(),
          });
          yield* h.tick("0 seconds");
          // Контейнер жив, но чтение журнала подключения падает на каждом
          // опросе (раз в 2 с) все 10 минут `LOGIN_LOG_TIMEOUT`.
          yield* h.tick("10 minutes");
          const warnings = h.fake.state.logged.filter((line) =>
            line.includes("Reading the Steam connection log failed"),
          );
          expect(warnings).toHaveLength(1);
          expect(warnings[0]).toContain("Warn");
          expect(warnings[0]).toContain('"sessionId":"s1"');
          // Журнал так и не пошёл (`noLog`) — наблюдение кончилось молча,
          // сессия идёт как шла.
          const reports = (yield* h.drain).filter(
            (report) => report._tag !== "Heartbeat",
          );
          expect(reports).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: false,
              sharedKeyboard: false,
            },
          ]);
        }),
      (fake) => {
        fake.state.connectionLogFails = true;
      },
    ));
});

describe("game end", () => {
  it("parseGameExit maps the wrapper's line to the game end", () => {
    expect(parseGameExit("code 0\n")).toBe("quit");
    expect(parseGameExit("code 1\n")).toBe("error");
    expect(parseGameExit("code 127\n")).toBe("error");
    expect(parseGameExit("code 128\n")).toBe("error");
    // bash отдаёт смерть от сигнала n как 128+n.
    expect(parseGameExit("code 139\n")).toBe("crash");
    expect(parseGameExit("code 134")).toBe("crash");
    expect(parseGameExit("code 129\n")).toBe("crash");
    expect(parseGameExit("code 192\n")).toBe("crash");
    // Выше 128+64 — не сигнал, а обычный код (`exit 255`, `exit -1`).
    expect(parseGameExit("code 193\n")).toBe("error");
    expect(parseGameExit("code 255\n")).toBe("error");
    expect(parseGameExit("signal 11\n")).toBe("crash");
    expect(parseGameExit("")).toBe("unknown");
    expect(parseGameExit("code\n")).toBe("unknown");
    expect(parseGameExit("code -1\n")).toBe("unknown");
    expect(parseGameExit("exit 0\n")).toBe("unknown");
  });

  it("GameState after the game exits carries the end", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        h.fake.state.gameExit = "code 139\n";
        yield* h.tick("5 seconds");
        expect(yield* h.drain).toEqual([
          { _tag: "GameState", sessionId: "s1", running: true },
          { _tag: "GameState", sessionId: "s1", running: false, end: "crash" },
        ]);
      }),
    ));

  it("no exit file gives unknown", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        h.fake.state.game = false;
        yield* h.tick("5 seconds");
        expect(yield* h.drain).toEqual([
          { _tag: "GameState", sessionId: "s1", running: true },
          {
            _tag: "GameState",
            sessionId: "s1",
            running: false,
            end: "unknown",
          },
        ]);
      }),
    ));

  it("launch options get the wrapper before start and lose it before the profile is packed", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          const collections =
            "/home/ubuntu/.local/share/Steam/userdata/22202/config/cloudstorage/cloud-storage-namespace-1.json";
          const localConfig =
            "/home/ubuntu/.local/share/Steam/userdata/22202/config/localconfig.vdf";
          expect(
            callsFrom(
              h.fake,
              "archiveSize cg-session-s1 /usr/local/bin/cg-game-exit",
            ),
          ).toEqual([
            "archiveSize cg-session-s1 /usr/local/bin/cg-game-exit",
            `getArchive cg-session-s1 ${loginUsers}`,
            `getArchive cg-session-s1 ${localConfig}`,
            "putArchive cg-session-s1 /home/ubuntu",
            "start cg-session-s1",
            "remove cg-s-s1-hold",
          ]);
          // put[0] — config.vdf засеянный disableShaderPreCaching (home пуст,
          // шаг раньше setLaunchOptions), put[1] — localconfig.vdf.
          const wrapped = findTarEntry(
            h.fake.state.put[1]!.tar,
            "localconfig.vdf",
          );
          expect(new TextDecoder().decode(wrapped)).toContain(
            '"LaunchOptions"\t\t"/usr/local/bin/cg-game-exit %command% -novid"',
          );

          // Остановка: Steam закрыт → обёртка снята → профиль пакуется.
          h.fake.state.home[localConfig] = new TextDecoder().decode(wrapped);
          h.fake.state.calls.length = 0;
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* h.tick("0 seconds");
          expect(h.fake.state.calls.slice(0, 8)).toEqual([
            "exec cg-session-s1 /usr/local/bin/cg-steam-shutdown",
            `getArchive cg-session-s1 ${loginUsers}`,
            `getArchive cg-session-s1 ${localConfig}`,
            "putArchive cg-session-s1 /home/ubuntu",
            // Коллекции Steam.
            `getArchive cg-session-s1 ${loginUsers}`,
            `getArchive cg-session-s1 ${collections}`,
            `getArchive cg-session-s1 ${localConfig}`,
            "exec cg-session-s1 /usr/local/bin/cg-profile-pack --gzip",
          ]);
          const restored = findTarEntry(
            h.fake.state.put[2]!.tar,
            "localconfig.vdf",
          );
          expect(new TextDecoder().decode(restored)).toContain(
            '"LaunchOptions"\t\t"-novid"',
          );
        }),
      (fake) => {
        fake.state.home[loginUsers] =
          '"users"\n{\n\t"76561197960287930"\n\t{\n\t\t"AccountName"\t\t"a"\n\t}\n}\n';
        fake.state.home[
          "/home/ubuntu/.local/share/Steam/userdata/22202/config/localconfig.vdf"
        ] =
          '"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" { "1794680" { "LaunchOptions" "-novid" } } } } } }';
      },
    ));
});
