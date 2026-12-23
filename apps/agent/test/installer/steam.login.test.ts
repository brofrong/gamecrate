import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { installReasons } from "../../src/Installer";
import { CONNECTION_LOG } from "../../src/steam/connectionLog";
import { testSteamLogin } from "../fakes";
import { findTarEntry } from "../tar";
import {
  LOGGED_ON,
  WAITING_FOR_CREDENTIALS,
  bytes,
  STEAMAPPS,
  run,
  install,
  callsFrom,
  steamInstalls,
  failed,
  removedWithScratch,
} from "./harness";

describe("Installer", () => {
  it("profile that cannot be restored fails before the installer starts", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install({
          ...install,
          profile: { version: 8, objectKey: "profiles/u1/missing.cgp" },
        });
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([failed(installReasons.profileRestore)]);
        expect(h.fake.state.calls).not.toContain("start cg-install-j1");
        expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
          removedWithScratch,
        );
      }),
    ));

  it("user without a profile fails at once with a Steam login hint", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install({ ...install, profile: null });
        yield* h.tick("0 seconds");
        expect(installReasons.steamLogin).toBe("Войдите в Steam");
        expect(yield* h.drain).toEqual([failed(installReasons.steamLogin)]);
        // Steam без входа ждал бы невидимый QR — контейнер не запускается.
        expect(h.fake.state.calls).not.toContain("start cg-install-j1");
        expect(h.fake.state.calls).not.toContain(
          `putArchive cg-install-j1 ${STEAMAPPS}`,
        );
        expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
          removedWithScratch,
        );
        expect(h.installer.running()).toEqual([]);
      }),
    ));

  it("installer with empty profile and a Steam login seeds and starts", () =>
    run((h) =>
      Effect.gen(function* () {
        const steamLogin = testSteamLogin();
        yield* h.installer.install({
          ...install,
          profile: null,
          steamLogin,
        });
        yield* h.tick("0 seconds");
        // Вход вписан, посев и старт прошли — установщик жив, причина
        // steamLogin не отправлена (есть чем войти).
        expect(h.installer.running()).toEqual(["j1"]);
        expect(yield* h.drain).toEqual([]);
        expect(h.fake.state.calls).toContain("start cg-install-j1");
        const seeded = h.fake.state.put.find((p) => p.path === "/home/ubuntu");
        if (seeded === undefined) throw new Error("no login seed archive");
        const local = findTarEntry(seeded.tar, "local.vdf");
        if (local === undefined) throw new Error("no local.vdf in archive");
        expect(new TextDecoder().decode(local)).toContain("ConnectCache");
      }),
    ));

  it("installer fails with steamLogin when Steam does not log on in time", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          h.fake.state.autoLogin = false;
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          // Клиент начал подключаться (журнал пошёл), но входа нет.
          h.fake.state.connectionLog += WAITING_FOR_CREDENTIALS;
          yield* h.tick("2 seconds");
          // Таймаут отсчитывается от первых строк журнала, а не от старта.
          yield* h.tick("88 seconds");
          expect(yield* h.drain).toEqual([]);
          yield* h.tick("2 seconds");
          expect(yield* h.drain).toEqual([failed(installReasons.steamLogin)]);
          expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
            removedWithScratch,
          );
          // До загрузки не дошли — профиль не сохраняется.
          expect(h.fake.state.calls).not.toContain("store.put u1");
          // Вход взят из профиля, этим запуском не вписан — предупреждения о
          // сломанном посеве нет.
          expect(
            logs.some((line) =>
              line.text.includes("Seeded Steam login was not accepted"),
            ),
          ).toBe(false);
        }),
      { logs },
    );
  });

  it("seeded login that Steam does not accept fails with steamLogin and a warning", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          h.fake.state.autoLogin = false;
          yield* h.installer.install({
            ...install,
            profile: null,
            steamLogin: testSteamLogin(),
          });
          yield* h.tick("0 seconds");
          h.fake.state.connectionLog += WAITING_FOR_CREDENTIALS;
          yield* h.tick("2 seconds");
          yield* h.tick("90 seconds");
          expect(yield* h.drain).toEqual([failed(installReasons.steamLogin)]);
          const warning = logs.find((line) =>
            line.text.includes("Seeded Steam login was not accepted"),
          );
          expect(warning?.level).toBe("Warn");
          expect(warning?.text).toContain("j1");
          expect(warning?.text).toContain("u1");
        }),
      { logs },
    );
  });

  it("Steam bootstrap before the connection log does not eat the logon timeout", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.autoLogin = false;
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        // Клиент обновляется/распаковывается: журнал подключения пока пуст —
        // это не «не вошёл», 90 с ещё не пошли.
        yield* h.tick("5 minutes");
        expect(yield* h.drain).toEqual([]);
        expect(h.installer.running()).toEqual(["j1"]);
        h.fake.state.connectionLog += LOGGED_ON;
        yield* h.tick("2 seconds");
        steamInstalls(h.fake);
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j1",
            sizeBytes: 88382496,
            buildId: "12345",
          },
        ]);
      }),
    ));

  it("installer waits for Steam's logon attempt before the logon timeout", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.autoLogin = false;
        yield* h.installer.install(install); // steamLoginTimeoutSeconds: 90
        yield* h.tick("0 seconds");
        // t0: клиент начал подключаться (журнал пошёл), но ещё не позвал
        // LogOn() — на части железа UI Steam готовится к этому ~80 с.
        h.fake.state.connectionLog +=
          "[2026-10-26 12:34:16] Client version 1792618285\n" +
          "[2026-10-26 12:34:16] CCMInterface::SetSteamID [U:1:1]\n";
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([]);
        // t0+80s: только теперь клиент зовёт LogOn(). Таймаут, отсчитанный от t0,
        // истёк бы на t0+90 — до ответа сервера; это тест и ловит.
        yield* h.tick("78 seconds");
        h.fake.state.connectionLog +=
          "[2026-10-26 12:35:36] [Logged Off, 4, 0] [U:1:1] LogOn() called; " +
          "not connected yet, scheduling connection.\n";
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([]);
        // t0+100s: сервер ответил `'OK'` — через 20 с после попытки, задолго
        // до steamLoginTimeoutSeconds (90), который отсчитывается от попытки.
        yield* h.tick("18 seconds");
        expect(yield* h.drain).toEqual([]);
        h.fake.state.connectionLog +=
          "[2026-10-26 12:37:16] RecvMsgClientLogOnResponse() : [U:1:1] 'OK'\n";
        yield* h.tick("2 seconds");
        steamInstalls(h.fake);
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j1",
            sizeBytes: 88382496,
            buildId: "12345",
          },
        ]);
      }),
    ));

  it("installer fails with steamLogin when Steam never attempts to log on", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          h.fake.state.autoLogin = false;
          yield* h.installer.install({
            ...install,
            profile: null,
            steamLogin: testSteamLogin(),
          });
          yield* h.tick("0 seconds");
          // Клиент начал подключаться, но так и не позвал LogOn(): застрял в
          // своём окне входа (посев не распознан) — это не STALL_TIMEOUT.
          h.fake.state.connectionLog +=
            "[2026-10-23 10:00:01] Initializing connection manager\n" +
            "[2026-10-23 10:00:02] UI Request: connect\n";
          yield* h.tick("2 seconds");
          expect(yield* h.drain).toEqual([]);
          yield* h.tick("4 minutes");
          expect(yield* h.drain).toEqual([]);
          yield* h.tick("58 seconds");
          expect(yield* h.drain).toEqual([]);
          yield* h.tick("2 seconds");
          expect(yield* h.drain).toEqual([failed(installReasons.steamLogin)]);
          const warning = logs.find((line) =>
            line.text.includes("Seeded Steam login was not accepted"),
          );
          expect(warning?.level).toBe("Warn");
        }),
      { logs },
    );
  });

  it("failed login seed write fails with profileRestore and never logs the secrets", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          h.fake.state.failSeed = true;
          yield* h.installer.install({
            ...install,
            profile: null,
            steamLogin: testSteamLogin({
              accountName: "s3cr3t-account-name",
              refreshToken: "SECRET-REFRESH-TOKEN",
            }),
          });
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            failed(installReasons.profileRestore),
          ]);
          expect(h.fake.state.calls).not.toContain("start cg-install-j1");
          expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
            removedWithScratch,
          );
          const text = logs.map((line) => line.text).join("\n");
          // Причина сбоя в логе есть…
          expect(text).toContain("putArchive failed (500)");
          // …а токена и имени аккаунта — нет.
          expect(text).not.toContain("SECRET-REFRESH-TOKEN");
          expect(text).not.toContain("s3cr3t-account-name");
        }),
      { logs },
    );
  });

  it("installer ignores Logged On lines written before start", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.autoLogin = false;
        // Строки шаблона клиента, осевшие в overlay до старта этого контейнера.
        h.fake.state.connectionLog = LOGGED_ON;
        yield* h.installer.install({
          ...install,
          steamLoginTimeoutSeconds: 5,
        });
        yield* h.tick("0 seconds");
        // После старта дописаны строки без входа (старый `'OK'` до смещения не считается).
        h.fake.state.connectionLog += WAITING_FOR_CREDENTIALS;
        yield* h.tick("2 seconds");
        yield* h.tick("5 seconds");
        expect(yield* h.drain).toEqual([failed(installReasons.steamLogin)]);
      }),
    ));

  it("installer proceeds after logon and commits steamLoginSeeded", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.autoLogin = false;
        const putAt = "2026-10-29T10:00:00.123Z";
        const steamLogin = testSteamLogin({ putAt });
        yield* h.installer.install({
          ...install,
          profile: null,
          steamLogin,
        });
        yield* h.tick("0 seconds");
        // Контейнер жив, вход пока не пришёл.
        expect(h.installer.running()).toEqual(["j1"]);
        expect(yield* h.drain).toEqual([]);
        h.fake.state.connectionLog += LOGGED_ON;
        yield* h.tick("2 seconds");
        steamInstalls(h.fake);
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j1",
            sizeBytes: 88382496,
            buildId: "12345",
          },
        ]);
        expect(h.fake.state.commits).toEqual([
          {
            userId: "u1",
            baseVersion: null,
            objectKey: "profiles/u1/new.cgp",
            sizeBytes: bytes("installer-home-tar").length,
            steamLoginSeeded: true,
            steamLoginPutAt: putAt,
          },
        ]);
      }),
    ));

  it("the install commit carries Steam collections", () =>
    run((h) =>
      Effect.gen(function* () {
        const steam = "/home/ubuntu/.local/share/Steam";
        h.fake.state.home = {
          [`${steam}/config/loginusers.vdf`]:
            '"users" { "76561197960265729" { "AccountName" "a" } }',
          [`${steam}/userdata/1/config/cloudstorage/cloud-storage-namespace-1.json`]:
            JSON.stringify([
              [
                "user-collections.uc-1",
                {
                  value: JSON.stringify({ id: "uc-1", name: "A", added: [10] }),
                },
              ],
            ]),
        };
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        steamInstalls(h.fake);
        yield* h.tick("2 seconds");
        expect(h.fake.state.commits.map((c) => c.steamLibraries)).toEqual([
          [
            {
              steamId: "76561197960265729",
              collections: [{ id: "uc-1", name: "A", appIds: [10] }],
            },
          ],
        ]);
      }),
    ));

  it("InstallGame with steamLoginResetAt clears login before seeding and echoes it", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.autoLogin = false;
        const steamLogin = testSteamLogin();
        const steamLoginResetAt = "2026-10-28T10:00:00.000Z";
        yield* h.installer.install({
          ...install,
          profile: null,
          steamLogin,
          steamLoginResetAt,
        });
        yield* h.tick("0 seconds");
        // Восстановление профиля (пустой дом) → стирание (четыре чтения, дом
        // пуст — запись не нужна) → посев (ещё четыре чтения и запись) → манифест → старт.
        expect(callsFrom(h.fake, "create cg-install-j1")).toEqual([
          "create cg-install-j1",
          "remove cg-i-j1-hold",
          "create cg-i-j1-hold",
          "start cg-i-j1-hold",
          "volumeExists cg-home-u1",
          "getArchive cg-install-j1 /home/ubuntu/.local/share/Steam/local.vdf",
          "getArchive cg-install-j1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "getArchive cg-install-j1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "getArchive cg-install-j1 /home/ubuntu/.steam/registry.vdf",
          "getArchive cg-install-j1 /home/ubuntu/.local/share/Steam/local.vdf",
          "getArchive cg-install-j1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "getArchive cg-install-j1 /home/ubuntu/.local/share/Steam/config/config.vdf",
          "getArchive cg-install-j1 /home/ubuntu/.steam/registry.vdf",
          "putArchive cg-install-j1 /home/ubuntu",
          `putArchive cg-install-j1 ${STEAMAPPS}`,
          `archiveSize cg-install-j1 ${CONNECTION_LOG}`,
          "start cg-install-j1",
          "remove cg-i-j1-hold",
        ]);
        h.fake.state.connectionLog += LOGGED_ON;
        yield* h.tick("2 seconds");
        steamInstalls(h.fake);
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j1",
            sizeBytes: 88382496,
            buildId: "12345",
          },
        ]);
        expect(h.fake.state.commits[0]?.steamLoginResetAt).toBe(
          steamLoginResetAt,
        );
      }),
    ));

  it("InstallGame without steamLoginResetAt does not clear and the commit omits it", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.autoLogin = false;
        const steamLogin = testSteamLogin();
        yield* h.installer.install({ ...install, profile: null, steamLogin });
        yield* h.tick("0 seconds");
        expect(
          h.fake.state.calls.filter(
            (call) =>
              call ===
              "getArchive cg-install-j1 /home/ubuntu/.local/share/Steam/local.vdf",
          ),
        ).toHaveLength(1);
        h.fake.state.connectionLog += LOGGED_ON;
        yield* h.tick("2 seconds");
        steamInstalls(h.fake);
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j1",
            sizeBytes: 88382496,
            buildId: "12345",
          },
        ]);
        expect("steamLoginResetAt" in (h.fake.state.commits[0] ?? {})).toBe(
          false,
        );
        // Вход без метки (старый оркестратор) — и в коммите метки нет.
        expect("steamLoginPutAt" in (h.fake.state.commits[0] ?? {})).toBe(
          false,
        );
      }),
    ));

  it("reset with no new seed aborts at once instead of waiting for a login that cannot come", () =>
    run((h) =>
      Effect.gen(function* () {
        const steamLoginResetAt = "2026-10-28T10:00:00.000Z";
        // Дом не пуст (профиль из фикстуры), но вход этим запуском стёрт, и
        // посева нет: Steam без учётных данных никогда не дойдёт до
        // STEAM_LOGON_ATTEMPT, и установщик держал бы слот до
        // STEAM_CLIENT_START_TIMEOUT. Ждём немедленного Abort.
        yield* h.installer.install({ ...install, steamLoginResetAt });
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([failed(installReasons.steamLogin)]);
        // Контейнер не стартует вовсе — дальше ждать нечего.
        expect(h.fake.state.calls).not.toContain("start cg-install-j1");
        expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
          removedWithScratch,
        );
        expect(h.fake.state.calls).not.toContain("store.put u1");
        expect(h.installer.running()).toEqual([]);
      }),
    ));
});
