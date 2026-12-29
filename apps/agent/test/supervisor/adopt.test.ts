// Контейнеры прошлого запуска агента и остановка неизвестной сессии.
import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { LogSink } from "../../src/logs/LogSink";
import { run, callsFrom, removedWithLayers, unmarked, until } from "./harness";

describe("SessionSupervisor", () => {
  it("stop of an unknown session reports Stopped without cloud sync", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          for (const sessionId of ["nope", "foreign", "ours", "kept"]) {
            yield* h.supervisor.handle({ _tag: "StopSession", sessionId });
            yield* h.tick("0 seconds");
          }
          expect(yield* h.drain).toEqual(
            ["nope", "foreign", "ours", "kept"].map((sessionId) => ({
              _tag: "Stopped",
              sessionId,
              cloudSynced: false,
              profileSaved: false,
            })),
          );
          // Наш контейнер не удаляется никогда: дом в его слоях. Запущенный без
          // меток профиля (сохранить нечем) только останавливается, остановленный
          // не трогается.
          expect(callsFrom(h.fake, "inspect cg-session-nope")).toEqual([
            "inspect cg-session-nope",
            "inspect cg-session-foreign",
            "inspect cg-session-ours",
            "stop cg-session-ours 15",
            "inspect cg-session-kept",
          ]);
        }),
      (fake) => {
        fake.state.inspected = {
          "cg-session-foreign": {
            name: "cg-session-foreign",
            labels: { "com.example": "x" },
            running: true,
          },
          "cg-session-ours": {
            name: "cg-session-ours",
            labels: { "cg.session": "ours" },
            running: true,
          },
          "cg-session-kept": {
            name: "cg-session-kept",
            labels: { "cg.session": "kept" },
            running: false,
          },
        };
      },
    ));

  it("stop of an untracked running session container saves its profile first", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          // Например, docker stop не удался при прошлой остановке: контейнер жив,
          // но агент его уже не ведёт.
          yield* h.supervisor.handle({
            _tag: "StopSession",
            sessionId: "lost",
          });
          yield* h.tick("0 seconds");
          expect(
            callsFrom(
              h.fake,
              "exec cg-session-lost /usr/local/bin/cg-steam-shutdown",
            ),
          ).toEqual([
            "exec cg-session-lost /usr/local/bin/cg-steam-shutdown",
            "getArchive cg-session-lost /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
            // Коллекции Steam.
            "getArchive cg-session-lost /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
            "exec cg-session-lost /usr/local/bin/cg-profile-pack --gzip",
            "archiveSize cg-session-lost /tmp/cg-profile.tar",
            "getArchive cg-session-lost /tmp/cg-profile.tar",
            "store.put ul",
            "commit profiles/ul/new.cgp",
            ...removedWithLayers("lost").slice(0, 4),
          ]);
          expect(h.fake.state.commits[0]?.baseVersion).toBe(5);
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "lost",
              cloudSynced: false,
              profileSaved: true,
            },
          ]);
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => {
        fake.state.inspected = {
          "cg-session-lost": {
            name: "cg-session-lost",
            labels: {
              "cg.session": "lost",
              "cg.slot": "0",
              "cg.app": "1794680",
              "cg.user": "ul",
              "cg.base-version": "5",
            },
            running: true,
          },
        };
      },
    ));

  it("adopts labelled containers on startup", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          expect(h.fake.state.calls).toContain("list cg.session");
          // Остановленный контейнер (несохранённый профиль) агент не удаляет никогда.
          expect(h.fake.state.calls).not.toContain("remove cg-session-old");
          expect(h.fake.state.calls).toContain("remove cg-session-bad");
          expect(h.fake.state.created).toEqual([]);
          expect(yield* h.supervisor.snapshot).toEqual([
            {
              sessionId: "a",
              slot: 1,
              streamUrl: "http://cg-session-a:8080",
              gameRunning: true,
            },
          ]);
          // Подхваченная сессия ведётся как обычная: игра вышла → облако → стоп.
          yield* h.drain;
          h.fake.state.game = false;
          h.fake.state.cloud = 3;
          yield* h.tick("5 seconds");
          yield* h.tick("2 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "GameState",
              sessionId: "a",
              running: false,
              end: "unknown",
            },
            {
              _tag: "Stopped",
              sessionId: "a",
              cloudSynced: true,
              profileSaved: true,
            },
          ]);
          // Пользователь и базовая версия профиля — из меток контейнера.
          expect(h.fake.state.commits).toEqual([
            {
              userId: "ua",
              baseVersion: 3,
              objectKey: "profiles/ua/new.cgp",
              sizeBytes: expect.any(Number),
              steamLoginSeeded: false,
            },
          ]);
          expect(callsFrom(h.fake, "stop cg-session-a 15")).toEqual(
            removedWithLayers("a"),
          );
        }),
      (fake) => {
        // Слои подхваченной сессии создал прошлый запуск агента.
        mkdirSync(join(fake.state.scratch, "a", "client", "upper"), {
          recursive: true,
        });
        fake.state.game = true;
        fake.state.cloud = 2;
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
          {
            name: "cg-session-old",
            labels: { "cg.session": "old", "cg.slot": "0", "cg.app": "1" },
            running: false,
          },
          {
            // Контейнер MVP-2 (без cg.user) — подхватывать нечего.
            name: "cg-session-bad",
            labels: { "cg.session": "bad", "cg.slot": "0", "cg.app": "1" },
            running: true,
          },
        ];
      },
    ));

  // Контейнер пережил перезапуск агента —
  // `addSecret` для его пароля вызывается не в `launch` (этот процесс его не
  // создавал), а в `adoptRunning`, читающим пароль из `Config.Env` через
  // `inspect` (список `cg.session` его не отдаёт).
  it("adopted session's password is masked in shipped container lines", () => {
    const password = "adopted-session-secret-value";
    const sink = LogSink.make();
    return run(
      (h) =>
        Effect.gen(function* () {
          // Контейнер уже шёл при старте агента — подхвачен `adopt`/`adoptRunning`.
          expect(yield* h.supervisor.snapshot).toEqual([
            {
              sessionId: "a",
              slot: 1,
              streamUrl: "http://cg-session-a:8080",
              gameRunning: true,
            },
          ]);
          yield* h.drain;
          // Строка появляется в выводе контейнера уже после подхвата, пока
          // сессия ещё жива — как в «session cleanup flushes tails before
          // docker remove», но для подхваченной (не запущенной этим
          // процессом) сессии.
          // Форма строки без `key=value` — иначе общая регекс-маскировка
          // (`password|passwd|…` в `plainKeyValueRe`) замаскировала бы её и
          // без `addSecret`, и тест ничего не проверял бы.
          h.fake.state.containerLogLines = [
            {
              stream: "stdout",
              at: new Date().toISOString(),
              text: `container resumed session, note ${password} ok`,
            },
          ];
          h.fake.state.game = false;
          h.fake.state.cloud = 3;
          yield* h.tick("5 seconds");
          yield* h.tick("2 seconds");
          yield* until(h, () =>
            h.fake.state.calls.includes("remove cg-session-a"),
          );
          yield* h.drain;
          expect(h.fake.state.calls).toContain("remove cg-session-a");

          const containerLines = sink
            .take(100)
            .filter((line) => line.source === "container");
          expect(containerLines.map((line) => line.message)).toEqual([
            "container resumed session, note *** ok",
          ]);
        }),
      (fake) => {
        fake.state.game = true;
        fake.state.cloud = 2;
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
            env: [`PASSWD=${password}`],
          },
        ];
      },
      { logSink: sink },
    );
  });

  // Если `addSecret` идёт после `startTails`, первые строки хвоста уходят немаскированными.
  // Когда тело теста получает управление, хвосты подхваченной сессии уже запущены —
  // секрет к этому моменту должен быть в `LogSink`: гонки подхвата и хвостов нет.
  it("adopted session's password is registered in LogSink before tails start", () => {
    const password = "adopted-session-secret-two";
    const sink = LogSink.make();
    return run(
      (h) =>
        Effect.sync(() => {
          expect(h.fake.state.calls).toContain("inspect cg-session-a");
          expect(h.fake.state.calls).toContain(
            "logLines cg-session-a follow=true",
          );
          expect(sink.secrets()).toContain(password);
        }),
      (fake) => {
        fake.state.game = true;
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
            // У контейнера нового агента `PASSWD` пустой, у старого пароль в нём.
            env: ["PASSWD=", `SELKIES_BASIC_AUTH_PASSWORD=${password}`],
          },
        ];
      },
      { logSink: sink },
    );
  });

  it("startup unmarks stopped session containers", () =>
    run(
      (h) =>
        Effect.sync(() => {
          // Агент мог упасть между остановкой и снятием метки.
          expect(
            callsFrom(h.fake, "remove cg-s-old-unmark").slice(0, 5),
          ).toEqual(unmarked("old"));
          const calls = h.fake.state.calls;
          expect(calls).not.toContain("remove cg-session-old");
          expect(calls).not.toContain("start cg-session-old");
          expect(calls).not.toContain("removeVolume cg-s-old-client");
          expect(existsSync(join(h.fake.state.scratch, "old"))).toBe(true);
        }),
      (fake) => {
        mkdirSync(join(fake.state.scratch, "old", "client", "work"), {
          recursive: true,
        });
        fake.state.existing = [
          {
            name: "cg-session-old",
            labels: { "cg.session": "old" },
            running: false,
          },
        ];
      },
    ));

  it("startup removes leftover helpers before unmarking stopped sessions", () =>
    run(
      (h) =>
        Effect.sync(() => {
          // Агент упал посреди старта: тома ещё держит помощник hold. Метку
          // снимать можно только с размонтированных томов.
          const calls = h.fake.state.calls;
          expect(calls).toContain("remove cg-s-old-hold");
          expect(calls.indexOf("remove cg-s-old-hold")).toBeLessThan(
            calls.indexOf("create cg-s-old-unmark"),
          );
        }),
      (fake) => {
        mkdirSync(join(fake.state.scratch, "old", "client", "work"), {
          recursive: true,
        });
        fake.state.existing = [
          {
            name: "cg-session-old",
            labels: { "cg.session": "old" },
            running: false,
          },
        ];
        fake.state.helpers = [
          {
            name: "cg-s-old-hold",
            labels: { "cg.helper": "hold" },
            running: true,
          },
        ];
      },
    ));

  it("StopSession for an unknown container without profile labels unmarks after stop", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "x" });
          yield* h.tick("0 seconds");
          expect(callsFrom(h.fake, "stop cg-session-x 15")).toEqual([
            "stop cg-session-x 15",
            ...unmarked("x"),
          ]);
          expect(yield* h.drain).toEqual([
            {
              _tag: "Stopped",
              sessionId: "x",
              cloudSynced: false,
              profileSaved: false,
            },
          ]);
        }),
      (fake) => {
        mkdirSync(join(fake.state.scratch, "x", "apps", "work"), {
          recursive: true,
        });
        fake.state.inspected = {
          "cg-session-x": {
            name: "cg-session-x",
            labels: { "cg.session": "x" },
            running: true,
          },
        };
      },
    ));

  it("agent start removes orphan cg-s volumes and scratch", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const calls = h.fake.state.calls;
          // Тома и scratch без контейнера — убраны.
          for (const id of ["gone", "gone2"])
            expect(calls).toContain(`removeVolume cg-s-${id}-client`);
          expect(calls).toContain("create cg-s-gone2-cleanup");
          expect(h.fake.state.created).toContainEqual(
            expect.objectContaining({
              name: "cg-s-gone2-cleanup",
              entrypoint: ["rm", "-rf", join(h.fake.state.scratch, "gone2")],
            }),
          );
          // У остановленного контейнера слои его — не трогаются, сам он тоже.
          expect(calls).not.toContain("removeVolume cg-s-kept-client");
          expect(calls).not.toContain("create cg-s-kept-cleanup");
          expect(calls).not.toContain("remove cg-session-kept");
          // Посторонние каталоги в scratch не трогаются.
          expect(calls).not.toContain("removeVolume cg-s-not an id-client");
          // Слой клиента установщика (`<SCRATCH_DIR>/.install/<jobId>`) — не
          // сессия: его убирает только Installer.
          expect(calls.filter((call) => call.includes(".install"))).toEqual([]);
          expect(calls.filter((call) => call.includes("cg-s-j1"))).toEqual([]);
          expect(
            h.fake.state.created.filter((spec) =>
              spec.entrypoint?.some((arg) => arg.includes(".install")),
            ),
          ).toEqual([]);
          expect(
            existsSync(
              join(h.fake.state.scratch, ".install", "j1", "client", "upper"),
            ),
          ).toBe(true);
          // Забытые помощники убраны.
          expect(calls).toContain("remove cg-session-x-import");
          expect(yield* h.supervisor.snapshot).toEqual([]);
        }),
      (fake) => {
        const scratch = fake.state.scratch;
        mkdirSync(join(scratch, "gone2", "client", "work"), {
          recursive: true,
        });
        mkdirSync(join(scratch, "kept", "apps", "upper"), { recursive: true });
        mkdirSync(join(scratch, "not an id"), { recursive: true });
        mkdirSync(join(scratch, ".install", "j1", "client", "upper"), {
          recursive: true,
        });
        fake.state.labelledVolumes = [
          { name: "cg-s-gone-client", labels: { "cg.session": "gone" } },
          { name: "cg-s-gone-apps", labels: { "cg.session": "gone" } },
          { name: "cg-s-kept-client", labels: { "cg.session": "kept" } },
        ];
        fake.state.existing = [
          {
            name: "cg-session-kept",
            labels: { "cg.session": "kept", "cg.slot": "0", "cg.app": "1" },
            running: false,
          },
        ];
        fake.state.helpers = [
          {
            name: "cg-session-x-import",
            labels: { "cg.helper": "import" },
            running: false,
          },
        ];
      },
    ));
});
