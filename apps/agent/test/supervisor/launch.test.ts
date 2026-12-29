// Запуск сессии: проверка команды, контейнер, профиль, посев входа, готовность стрима.
import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { LogSink } from "../../src/logs/LogSink";
import { SHARED_KEYBOARD_LABEL } from "../../src/StreamAccess";
import { PROFILE_MAX_BYTES } from "../../src/profile/HomeProfile";
import { failReasons, GPU_FAILURE_LINE } from "../../src/SessionSupervisor";
import { CONNECTION_LOG } from "../../src/steam/connectionLog";
import { testSteamLogin } from "../fakes";
import { findTarEntry } from "../tar";
import {
  bytes,
  run,
  sessionSpecs,
  callsFrom,
  removedWithLayers,
  held,
  start,
  streamUrl,
  until,
  startReady,
} from "./harness";

describe("SessionSupervisor", () => {
  it("start creates container with slot port, labels, overlay mounts and env", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle(start);
        yield* h.tick("0 seconds");
        expect(sessionSpecs(h.fake)).toHaveLength(1);
        const spec = sessionSpecs(h.fake)[0];
        expect(spec).toEqual({
          name: "cg-session-s1",
          image: "cg-session:550.163.01",
          env: {
            CG_APP_ID: "1794680",
            DXVK_FRAME_RATE: "120",
            VKD3D_FRAME_RATE: "120",
            SELKIES_WEBRTC_UDP_MUX_PORT: "59001",
            SELKIES_WEBRTC_PUBLIC_IP: "203.0.113.7",
            PASSWD: "",
            SELKIES_BASIC_AUTH_PASSWORD: expect.any(String),
            CG_HOME_GATE: "/var/lib/cg-home/ready",
            SELKIES_MANUAL_WIDTH: "1920",
            SELKIES_MANUAL_HEIGHT: "1080",
            DISPLAY_SIZEW: "1920",
            DISPLAY_SIZEH: "1080",
            SELKIES_VIDEO_BITRATE: "10000,2000-40000",
          },
          labels: {
            "cg.session": "s1",
            "cg.slot": "1",
            "cg.app": "1794680",
            "cg.user": "u1",
            "cg.base-version": "",
            "cg.home-gate": "1",
          },
          network: "cg-sessions",
          udpPorts: [59001],
          // Тома дома нет: клиент Steam и библиотека — overlay-тома сессии.
          binds: [
            "/usr/lib/x86_64-linux-gnu/nvidia/current/libnvidia-allocator.so.550.163.01:/usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.1:ro",
            "/usr/lib/x86_64-linux-gnu/nvidia/current/libnvidia-allocator.so.550.163.01:/usr/lib/x86_64-linux-gnu/gbm/nvidia-drm_gbm.so:ro",
          ],
          mounts: [
            {
              volume: "cg-s-s1-client",
              target: "/home/ubuntu/.local/share/Steam",
            },
            {
              volume: "cg-s-s1-apps",
              target: "/home/ubuntu/.local/share/Steam/steamapps",
            },
          ],
          runtime: "nvidia",
          gpus: true,
          shmSizeBytes: 2 * 1024 * 1024 * 1024,
          // Ни sudo, ни su, ни pkexec в контейнере не поднимают права.
          securityOpt: ["no-new-privileges:true"],
          // Каталог для интерпозера геймпадов: без sudo entrypoint его не создаст.
          tmpfs: { "/dev/input": "mode=1777,size=64k,nosuid,nodev,noexec" },
        });
      }),
    ));

  it("session env gets the commanded display size", () =>
    run((h) =>
      Effect.gen(function* () {
        const envOf = (sessionId: string) =>
          sessionSpecs(h.fake).find(
            (spec) => spec.name === `cg-session-${sessionId}`,
          )?.env;

        // Разрешение из белого списка — ровно оно.
        yield* h.supervisor.handle({
          ...start,
          sessionId: "s-1440p",
          display: { width: 2560, height: 1440 },
        });
        yield* h.tick("0 seconds");
        expect(envOf("s-1440p")).toMatchObject({
          SELKIES_MANUAL_WIDTH: "2560",
          SELKIES_MANUAL_HEIGHT: "1440",
          DISPLAY_SIZEW: "2560",
          DISPLAY_SIZEH: "1440",
        });

        // Размер не из белого списка — умолчание 1920×1080.
        yield* h.supervisor.handle({
          ...start,
          sessionId: "s-bad",
          slot: 0,
          udpPort: 59000,
          display: { width: 1000, height: 700 },
        });
        yield* h.tick("0 seconds");
        expect(envOf("s-bad")).toMatchObject({
          SELKIES_MANUAL_WIDTH: "1920",
          SELKIES_MANUAL_HEIGHT: "1080",
          DISPLAY_SIZEW: "1920",
          DISPLAY_SIZEH: "1080",
        });

        // Поля нет вовсе (старый оркестратор) — тоже умолчание.
        yield* h.supervisor.handle({
          ...start,
          sessionId: "s-none",
          slot: 1,
          udpPort: 59001,
        });
        yield* h.tick("0 seconds");
        expect(envOf("s-none")).toMatchObject({
          SELKIES_MANUAL_WIDTH: "1920",
          SELKIES_MANUAL_HEIGHT: "1080",
          DISPLAY_SIZEW: "1920",
          DISPLAY_SIZEH: "1080",
        });
      }),
    ));

  it("SELKIES_VIDEO_BITRATE uses the tariff ceiling, missing field falls back to 40", () =>
    run((h) =>
      Effect.gen(function* () {
        const envOf = (sessionId: string) =>
          sessionSpecs(h.fake).find(
            (spec) => spec.name === `cg-session-${sessionId}`,
          )?.env;

        yield* h.supervisor.handle({
          ...start,
          sessionId: "s-20",
          maxBitrateMbps: 20,
        });
        yield* h.tick("0 seconds");
        expect(envOf("s-20")).toMatchObject({
          SELKIES_VIDEO_BITRATE: "10000,2000-20000",
        });

        // Поля нет вовсе (старый оркестратор) — потолок 40 Мбит/с.
        yield* h.supervisor.handle({
          ...start,
          sessionId: "s-none",
          slot: 0,
          udpPort: 59000,
        });
        yield* h.tick("0 seconds");
        expect(envOf("s-none")).toMatchObject({
          SELKIES_VIDEO_BITRATE: "10000,2000-40000",
        });
      }),
    ));

  it("start with less than MIN_FREE_GB free on the scratch FS fails without touching Docker", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const before = h.fake.state.dockerCalls;
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(failReasons.noSpace).toBe("На сервере закончилось место");
          expect(yield* h.drain).toEqual([
            { _tag: "Failed", sessionId: "s1", reason: failReasons.noSpace },
          ]);
          expect(h.fake.disk.checked).toEqual([
            h.fake.state.scratch,
            // Второй раз — после уборки локальных копий.
            h.fake.state.scratch,
          ]);
          expect(h.fake.state.dockerCalls).toBe(before);
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => {
        fake.disk.freeBytes = 20 * 1024 * 1024 * 1024 - 1;
      },
    ));

  it("start with exactly MIN_FREE_GB free goes ahead", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          expect(h.fake.disk.checked).toEqual([h.fake.state.scratch]);
        }),
      (fake) => {
        fake.disk.freeBytes = 20 * 1024 * 1024 * 1024;
      },
    ));

  it("free space that cannot be measured does not block the start", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          expect(h.fake.disk.checked).toEqual([h.fake.state.scratch]);
        }),
      (fake) => {
        fake.disk.fail = true;
      },
    ));

  it("each session container gets its own random account password", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle(start);
        yield* h.supervisor.handle({
          ...start,
          sessionId: "s2",
          slot: 0,
          udpPort: 59000,
        });
        yield* h.tick("0 seconds");
        const passwords = sessionSpecs(h.fake).map(
          (spec) => spec.env.SELKIES_BASIC_AUTH_PASSWORD,
        );
        expect(passwords).toHaveLength(2);
        for (const password of passwords) {
          expect(password).toMatch(/^[A-Za-z0-9_-]{32,}$/);
          expect(password).not.toBe("mypasswd");
        }
        expect(passwords[0]).not.toBe(passwords[1]);
        // Пароль не уходит ни в отчёты, ни в снимок.
        const visible = JSON.stringify([
          yield* h.drain,
          yield* h.supervisor.snapshot,
        ]);
        for (const password of passwords)
          expect(visible).not.toContain(password ?? "?");
      }),
    ));

  it("reports StreamReady when selkies answers", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          // Сессия видна с момента приёма команды: в снимке и в heartbeat.
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId),
          ).toEqual(["s1"]);
          yield* h.tick("10 seconds");
          expect(yield* h.drain).toEqual([]);
          h.fake.state.selkies = true;
          yield* h.tick("2 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: false,
              sharedKeyboard: false,
            },
          ]);
          yield* h.tick("20 seconds");
          expect(yield* h.drain).toEqual([
            { _tag: "Heartbeat", sessionIds: ["s1"] },
          ]);
        }),
      (fake) => {
        fake.state.selkies = false;
      },
    ));

  it("образ с меткой общей клавиатуры → StreamReady.sharedKeyboard true (задача 2)", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: false,
              sharedKeyboard: true,
            },
          ]);
        }),
      (fake) => {
        fake.state.inspected["cg-session-s1"] = {
          name: "cg-session-s1",
          labels: { "cg.session": "s1", [SHARED_KEYBOARD_LABEL]: "1" },
          running: true,
        };
      },
    ));

  it("образ без метки общей клавиатуры → StreamReady.sharedKeyboard false (задача 2)", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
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
        fake.state.inspected["cg-session-s1"] = {
          name: "cg-session-s1",
          labels: { "cg.session": "s1" },
          running: true,
        };
      },
    ));

  it("stream that never gets ready fails after 120 s and removes the container", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("118 seconds");
          expect(
            (yield* h.drain).filter((r) => r._tag !== "Heartbeat"),
          ).toEqual([]);
          yield* h.tick("4 seconds");
          expect(
            (yield* h.drain).filter((r) => r._tag !== "Heartbeat"),
          ).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.streamTimeout,
            },
          ]);
          expect(h.fake.state.calls).toContain("remove cg-session-s1");
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => {
        fake.state.selkies = false;
      },
    ));

  it("GPU compositor failure line in the log reports Failed", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("2 seconds");
          h.fake.state.logs = `x\n${GPU_FAILURE_LINE}; compositing in software\n`;
          yield* h.tick("2 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: "На сервере не работает захват экрана GPU",
            },
          ]);
          expect(h.fake.state.calls).toContain("remove cg-session-s1");
        }),
      (fake) => {
        fake.state.selkies = false;
      },
    ));

  it("hasStream only for its own session with a ready stream, until stop", () =>
    run((h) =>
      Effect.gen(function* () {
        expect(h.supervisor.hasStream("s1")).toBe(false);
        yield* startReady(h);
        expect(h.supervisor.hasStream("s1")).toBe(true);
        expect(h.supervisor.hasStream("s2")).toBe(false);
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        expect(h.supervisor.hasStream("s1")).toBe(false);
      }),
    ));

  it("docker failure reports Failed", () =>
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
          expect(yield* h.supervisor.snapshot).toEqual([]);
          // Контейнер не создан, другого с этим именем нет — слои убираются.
          expect(callsFrom(h.fake, "inspect cg-session-s1")).toEqual([
            "inspect cg-session-s1",
            ...removedWithLayers("s1").slice(2),
          ]);
          expect(h.fake.state.calls).not.toContain("remove cg-session-s1");
        }),
      (fake) => {
        fake.state.failCreate = true;
      },
    ));

  it("session failure log carries the reason", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          yield* h.drain;
          const failedLog = h.fake.state.logged.find((line) =>
            line.includes("Session failed"),
          );
          expect(failedLog).toContain('"s1"');
          expect(failedLog).toContain(failReasons.dockerStart);
        }),
      (fake) => {
        fake.state.failCreate = true;
      },
      { minLogLevel: "All" },
    ));

  it("failed create never removes an existing container of that name", () =>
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
          // Остановленный контейнер с несохранённым профилем и его слои целы.
          const calls = h.fake.state.calls;
          expect(calls).not.toContain("remove cg-session-s1");
          expect(calls).not.toContain("removeVolume cg-s-s1-client");
          expect(calls).not.toContain("create cg-s-s1-cleanup");
        }),
      (fake) => {
        fake.state.failCreate = true;
        fake.state.inspected = {
          "cg-session-s1": {
            name: "cg-session-s1",
            labels: { "cg.session": "s1" },
            running: false,
          },
        };
      },
    ));

  it("start of a known session re-reports state and creates nothing", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        h.fake.state.game = true;
        yield* h.tick("5 seconds");
        yield* h.drain;
        yield* h.supervisor.handle(start);
        yield* h.tick("0 seconds");
        expect(sessionSpecs(h.fake)).toHaveLength(1);
        expect(yield* h.drain).toEqual([
          {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl,
            protected: false,
            sharedKeyboard: false,
          },
          { _tag: "GameState", sessionId: "s1", running: true },
        ]);
      }),
    ));

  it("invalid StartSession is rejected without touching Docker", () =>
    run((h) =>
      Effect.gen(function* () {
        const before = h.fake.state.dockerCalls;
        const invalid: Array<Partial<typeof start>> = [
          { sessionId: "../../x" },
          { sessionId: "" },
          { sessionId: "a".repeat(65) },
          { userId: "u1:/etc" },
          { userId: "u 1" },
          { slot: 2 }, // slots = 2 → допустимы 0..1
          { slot: -1, udpPort: 58999 },
          { udpPort: 59002 }, // slot 1 → только 59001
        ];
        for (const patch of invalid)
          yield* h.supervisor.handle({ ...start, ...patch });
        yield* h.tick("0 seconds");
        expect(h.fake.state.dockerCalls).toBe(before);
        expect(yield* h.drain).toEqual(
          invalid.map((patch) => ({
            _tag: "Failed",
            sessionId: patch.sessionId ?? "s1",
            reason: failReasons.invalidCommand,
          })),
        );
        expect(yield* h.supervisor.snapshot).toEqual([]);
        // Невалидный StopSession просто игнорируется.
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "a/b" });
        yield* h.tick("0 seconds");
        expect(h.fake.state.dockerCalls).toBe(before);
        expect(yield* h.drain).toEqual([]);
      }),
    ));

  it("start restores profile before container start", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle({
          ...start,
          profile: { version: 7, objectKey: "profiles/u1/v7.cgp" },
        });
        yield* h.tick("0 seconds");
        expect(callsFrom(h.fake, "createVolume cg-s-s1-client")).toEqual([
          "createVolume cg-s-s1-client",
          "createVolume cg-s-s1-apps",
          "create cg-session-s1",
          "inspect cg-session-s1",
          ...held("s1"),
          "putArchive cg-session-s1 /home/ubuntu",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "putArchive cg-session-s1 /home/ubuntu",
          "archiveSize cg-session-s1 /usr/local/bin/cg-game-exit",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "start cg-session-s1",
          "remove cg-s-s1-hold",
        ]);
        // Профиль качается, пока готовятся слои и контейнер.
        expect(
          h.fake.state.calls.indexOf("store.get profiles/u1/v7.cgp"),
        ).toBeLessThan(h.fake.state.calls.indexOf("create cg-session-s1"));
        expect(h.fake.state.put[0]?.tar).toEqual(bytes("profile-v7-tar"));
        // Каталоги слоёв созданы агентом заранее.
        for (const layer of ["client", "apps"])
          for (const dir of ["upper", "work"])
            expect(
              existsSync(join(h.fake.state.scratch, "s1", layer, dir)),
            ).toBe(true);
        expect(h.fake.state.created[0]?.labels["cg.base-version"]).toBe("7");
        expect(yield* h.drain).toEqual([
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

  it("session seeds the Steam login before start", () =>
    run((h) =>
      Effect.gen(function* () {
        const steamLogin = testSteamLogin();
        yield* h.supervisor.handle({ ...start, steamLogin });
        yield* h.tick("0 seconds");
        // Архивы до старта и сам старт — по одному монтированию volatile-томов,
        // которое держит помощник cg-s-s1-hold.
        expect(callsFrom(h.fake, "create cg-session-s1")).toEqual([
          "create cg-session-s1",
          "inspect cg-session-s1",
          ...held("s1"),
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/local.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.steam/registry.vdf",
          "putArchive cg-session-s1 /home/ubuntu",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "putArchive cg-session-s1 /home/ubuntu",
          "archiveSize cg-session-s1 /usr/local/bin/cg-game-exit",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          `archiveSize cg-session-s1 ${CONNECTION_LOG}`,
          "start cg-session-s1",
          "remove cg-s-s1-hold",
        ]);
        const seeded = h.fake.state.put.find((p) => p.path === "/home/ubuntu");
        if (seeded === undefined) throw new Error("no login seed archive");
        const local = findTarEntry(seeded.tar, "local.vdf");
        if (local === undefined) throw new Error("no local.vdf in archive");
        expect(new TextDecoder().decode(local)).toContain("ConnectCache");
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        expect(h.fake.state.commits[0]?.steamLoginSeeded).toBe(true);
      }),
    ));

  it("StartSession with steamLoginResetAt clears login before seeding and echoes it", () =>
    run((h) =>
      Effect.gen(function* () {
        const steamLogin = testSteamLogin();
        const steamLoginResetAt = "2026-10-28T10:00:00.000Z";
        yield* h.supervisor.handle({ ...start, steamLogin, steamLoginResetAt });
        yield* h.tick("0 seconds");
        // Восстановление профиля (его в этой сессии нет — пустой дом) →
        // стирание (четыре чтения, дом пуст — запись не нужна) → посев
        // (ещё четыре чтения и запись) → старт.
        expect(callsFrom(h.fake, "create cg-session-s1")).toEqual([
          "create cg-session-s1",
          "inspect cg-session-s1",
          ...held("s1"),
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/local.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.steam/registry.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/local.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.steam/registry.vdf",
          "putArchive cg-session-s1 /home/ubuntu",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "putArchive cg-session-s1 /home/ubuntu",
          "archiveSize cg-session-s1 /usr/local/bin/cg-game-exit",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          `archiveSize cg-session-s1 ${CONNECTION_LOG}`,
          "start cg-session-s1",
          "remove cg-s-s1-hold",
        ]);
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        expect(h.fake.state.commits[0]?.steamLoginResetAt).toBe(
          steamLoginResetAt,
        );
      }),
    ));

  it("StartSession without steamLoginResetAt does not clear and the commit omits it", () =>
    run((h) =>
      Effect.gen(function* () {
        const steamLogin = testSteamLogin();
        yield* h.supervisor.handle({ ...start, steamLogin });
        yield* h.tick("0 seconds");
        // Без steamLoginResetAt — только посев, одно чтение каждого файла.
        expect(callsFrom(h.fake, "create cg-session-s1")).toEqual([
          "create cg-session-s1",
          "inspect cg-session-s1",
          ...held("s1"),
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/local.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "getArchive cg-session-s1 /home/ubuntu/.steam/registry.vdf",
          "putArchive cg-session-s1 /home/ubuntu",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "putArchive cg-session-s1 /home/ubuntu",
          "archiveSize cg-session-s1 /usr/local/bin/cg-game-exit",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          `archiveSize cg-session-s1 ${CONNECTION_LOG}`,
          "start cg-session-s1",
          "remove cg-s-s1-hold",
        ]);
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        expect("steamLoginResetAt" in (h.fake.state.commits[0] ?? {})).toBe(
          false,
        );
      }),
    ));

  it("session without a Steam login does not seed login files, shader settings still get written", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle(start);
        yield* h.tick("0 seconds");
        // Без входа посев (`seedSteamLogin`) не пишет ничего, но выключение
        // предкомпиляции шейдеров (`disableShaderPreCaching`) не зависит от
        // входа — пишет один архив с одним только config.vdf.
        expect(h.fake.state.put).toHaveLength(1);
        const tar = h.fake.state.put[0]?.tar;
        if (tar === undefined) throw new Error("expected one archive");
        expect(findTarEntry(tar, "local.vdf")).toBeUndefined();
        expect(findTarEntry(tar, "loginusers.vdf")).toBeUndefined();
        expect(findTarEntry(tar, "registry.vdf")).toBeUndefined();
        const config = findTarEntry(tar, "config.vdf");
        expect(config).toBeDefined();
        expect(new TextDecoder().decode(config)).toContain(
          "DisableShaderCache",
        );
        yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
        yield* h.tick("0 seconds");
        expect(h.fake.state.commits[0]?.steamLoginSeeded).toBe(false);
      }),
    ));

  it("start imports legacy cg-home volume when no profile", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(
            h.fake.state.calls.filter((call) => call.includes("-import")),
          ).toEqual([
            "remove cg-session-s1-import",
            "create cg-session-s1-import",
            "start cg-session-s1-import",
            "wait cg-session-s1-import",
            "archiveSize cg-session-s1-import /tmp/cg-profile.tar",
            "getArchive cg-session-s1-import /tmp/cg-profile.tar",
            "remove cg-session-s1-import",
          ]);
          expect(
            callsFrom(h.fake, "create cg-session-s1").filter(
              (call) => !call.includes("-import"),
            ),
          ).toEqual([
            "create cg-session-s1",
            "inspect cg-session-s1",
            ...held("s1"),
            "putArchive cg-session-s1 /home/ubuntu",
            "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
            "putArchive cg-session-s1 /home/ubuntu",
            "archiveSize cg-session-s1 /usr/local/bin/cg-game-exit",
            "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
            "start cg-session-s1",
            "remove cg-s-s1-hold",
          ]);
          expect(
            h.fake.state.created.find(
              (spec) => spec.name === "cg-session-s1-import",
            ),
          ).toEqual({
            name: "cg-session-s1-import",
            image: "cg-session:550.163.01",
            env: { HOME: "/home/ubuntu" },
            labels: { "cg.helper": "import" },
            network: "none",
            udpPorts: [],
            binds: [],
            // Старый том только читается.
            mounts: [
              { volume: "cg-home-u1", target: "/home/ubuntu", readOnly: true },
            ],
            runtime: "runc",
            gpus: false,
            shmSizeBytes: 64 * 1024 * 1024,
            securityOpt: ["no-new-privileges:true"],
            tmpfs: {},
            user: "1000",
            entrypoint: ["/usr/local/bin/cg-profile-pack", "--gzip"],
          });
          // В контейнер сессии — содержимое tar из помощника, затем отдельным
          // архивом config.vdf с выключенной предкомпиляцией шейдеров.
          expect(h.fake.state.put[0]).toEqual({
            container: "cg-session-s1",
            path: "/home/ubuntu",
            tar: bytes("legacy-home-tar"),
          });
          expect(h.fake.state.put).toHaveLength(2);
          expect(h.fake.state.calls).not.toContain("removeVolume cg-home-u1");
        }),
      (fake) => {
        fake.state.volumes = ["cg-home-u1"];
      },
    ));

  it("first login starts with an empty home", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* startReady(h);
        expect(callsFrom(h.fake, "create cg-session-s1")).toEqual([
          "create cg-session-s1",
          "inspect cg-session-s1",
          ...held("s1"),
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "putArchive cg-session-s1 /home/ubuntu",
          "archiveSize cg-session-s1 /usr/local/bin/cg-game-exit",
          "getArchive cg-session-s1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "start cg-session-s1",
          "remove cg-s-s1-hold",
        ]);
        expect(h.fake.state.put).toHaveLength(1);
      }),
    ));

  it("profile that cannot be restored fails the session before start", () =>
    run((h) =>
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
        expect(h.fake.state.calls).not.toContain("start cg-session-s1");
        // Без профиля контейнер не удерживают и не запускают: сразу убирают вместе со слоями.
        expect(h.fake.state.calls).not.toContain("create cg-s-s1-hold");
        expect(callsFrom(h.fake, "remove cg-session-s1")).toEqual(
          removedWithLayers("s1").slice(1),
        );
      }),
    ));

  it("session password is masked in shipped lines", () => {
    const sink = LogSink.make();
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* startReady(h);
          const password =
            sessionSpecs(h.fake)[0]?.env.SELKIES_BASIC_AUTH_PASSWORD ?? "";
          expect(password.length).toBeGreaterThanOrEqual(6);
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
            `Login OK, PASSWD=${password}\n`,
          );
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* until(h, () =>
            h.fake.state.calls.includes("remove cg-session-s1"),
          );
          yield* h.drain;

          const steamLines = sink
            .take(100)
            .filter((line) => line.source === "steam");
          expect(steamLines.map((line) => line.message)).toEqual([
            "Login OK, PASSWD=***",
          ]);
        }),
      () => {},
      { logSink: sink },
    );
  });

  it("legacy cg-home over 1 GiB fails the start with a clear reason", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.profileTooLarge,
            },
          ]);
          expect(failReasons.profileTooLarge).toBe(
            "Профиль пользователя слишком большой (больше 1 ГиБ)",
          );
          const calls = h.fake.state.calls;
          expect(calls).toContain(
            "archiveSize cg-session-s1-import /tmp/cg-profile.tar",
          );
          expect(calls).not.toContain(
            "getArchive cg-session-s1-import /tmp/cg-profile.tar",
          );
          expect(calls).not.toContain("start cg-session-s1");
          // Помощник импорта убран, старый том не тронут.
          expect(calls.at(-1)).not.toBe("start cg-session-s1-import");
          expect(calls).not.toContain("removeVolume cg-home-u1");
        }),
      (fake) => {
        fake.state.volumes = ["cg-home-u1"];
        fake.state.legacySize = PROFILE_MAX_BYTES + 1;
      },
    ));
});
