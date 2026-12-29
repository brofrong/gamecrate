import { describe, expect, it } from "bun:test";
import {
  existsSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { AgentReport } from "@cg/rpc";
import { Deferred, Duration, Effect } from "effect";
import {
  installReasons,
  STALL_TIMEOUT,
  stubManifest,
} from "../../src/Installer";
import { extractSingleFile } from "../../src/profile/codec";
import { LogSink } from "../../src/logs/LogSink";
import { CONNECTION_LOG } from "../../src/steam/connectionLog";
import { testSteamLogin } from "../fakes";
import { findTarEntry } from "../tar";
import {
  LOGGED_ON,
  bytes,
  STEAMAPPS,
  acf,
  updatedOnLaunch,
  installed,
  tree,
  write,
  upperOf,
  clientUpperOf,
  layerDirsExist,
  type Harness,
  run,
  install,
  callsFrom,
  steamInstalls,
  failed,
  removedWithScratch,
  sharedInstall,
  synced,
  bytesOf,
} from "./harness";

describe("Installer", () => {
  it("writes stub manifest before starting the installer container", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        expect(h.installer.running()).toEqual(["j1"]);
        expect(callsFrom(h.fake, "createVolume cg-i-j1-client")).toEqual([
          "createVolume cg-i-j1-client",
          "createVolume cg-i-j1-apps",
          "create cg-install-j1",
          // Архивы до старта и старт — по одному монтированию тома клиента
          // (volatile), которое держит помощник.
          "remove cg-i-j1-hold",
          "create cg-i-j1-hold",
          "start cg-i-j1-hold",
          "store.get profiles/u1/v7.cgp",
          "putArchive cg-install-j1 /home/ubuntu",
          "getArchive cg-install-j1 /home/ubuntu/.local/share/Steam/local.vdf",
          `putArchive cg-install-j1 ${STEAMAPPS}`,
          `archiveSize cg-install-j1 ${CONNECTION_LOG}`,
          "start cg-install-j1",
          "remove cg-i-j1-hold",
        ]);
        // Слой клиента Steam — на SCRATCH_DIR (NVMe: pressure-vessel копирует
        // рантайм с fsync), в подкаталоге `.install`, который не id сессии;
        // слой steamapps — в INSTALL_SCRATCH_DIR (ФС библиотеки, перенос `rename`).
        for (const dir of ["upper", "work"]) {
          expect(
            existsSync(
              join(h.fake.state.scratch, ".install", "j1", "client", dir),
            ),
          ).toBe(true);
          expect(
            existsSync(join(h.fake.state.installScratch, "j1", "apps", dir)),
          ).toBe(true);
          expect(
            existsSync(join(h.fake.state.installScratch, "j1", "client", dir)),
          ).toBe(false);
          expect(
            existsSync(
              join(h.fake.state.scratch, ".install", "j1", "apps", dir),
            ),
          ).toBe(false);
        }
        expect(readdirSync(h.fake.state.scratch)).toEqual([".install"]);
        expect(
          h.fake.state.created.filter(
            (spec) => spec.labels["cg.helper"] === undefined,
          ),
        ).toEqual([
          {
            name: "cg-install-j1",
            image: "cg-session:550.163.01",
            env: {
              CG_MODE: "install",
              PASSWD: "",
              SELKIES_BASIC_AUTH_PASSWORD: expect.any(String),
            },
            labels: { "cg.install": "j1", "cg.app": "736260", "cg.user": "u1" },
            network: "cg-sessions",
            // Стрим не нужен: порт наружу не публикуется.
            udpPorts: [],
            binds: [
              "/usr/lib/x86_64-linux-gnu/nvidia/current/libnvidia-allocator.so.550.163.01:/usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.1:ro",
              "/usr/lib/x86_64-linux-gnu/nvidia/current/libnvidia-allocator.so.550.163.01:/usr/lib/x86_64-linux-gnu/gbm/nvidia-drm_gbm.so:ro",
            ],
            mounts: [
              {
                volume: "cg-i-j1-client",
                target: "/home/ubuntu/.local/share/Steam",
              },
              { volume: "cg-i-j1-apps", target: STEAMAPPS },
            ],
            runtime: "nvidia",
            gpus: true,
            shmSizeBytes: 2 * 1024 * 1024 * 1024,
            securityOpt: ["no-new-privileges:true"],
            tmpfs: { "/dev/input": "mode=1777,size=64k,nosuid,nodev,noexec" },
          },
        ]);
        const stub = h.fake.state.put.find((p) => p.path === STEAMAPPS);
        if (stub === undefined) throw new Error("no stub archive");
        const header = new TextDecoder().decode(stub.tar.subarray(0, 512));
        expect(header.slice(0, 100).replace(/\0+$/, "")).toBe(
          "appmanifest_736260.acf",
        );
        // 0644, uid/gid 1000 (ubuntu): Steam в контейнере перепишет файл.
        expect(header.slice(100, 107)).toBe("0000644");
        expect(header.slice(108, 115)).toBe("0001750");
        expect(header.slice(116, 123)).toBe("0001750");
        const content = new TextDecoder().decode(
          yield* extractSingleFile(stub.tar, "appmanifest_736260.acf"),
        );
        expect(content).toBe(stubManifest(736260));
        expect(content).toBe(
          '"AppState"\n{\n\t"appid"\t\t"736260"\n\t"Universe"\t\t"1"\n\t"installdir"\t\t"736260"\n\t"StateFlags"\t\t"1026"\n}\n',
        );
        // Восстановленный профиль — от его версии.
        expect(h.fake.state.put[0]?.tar).toEqual(bytes("profile-v7-tar"));
      }),
    ));

  it("reports progress from appmanifest bytes", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "88",
          BytesDownloaded: "44",
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 44,
            bytesTotal: 88,
          },
        ]);
        // Без изменений — без отчёта.
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([]);
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "88",
          BytesDownloaded: "80",
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 80,
            bytesTotal: 88,
          },
        ]);
      }),
    ));

  const LOCAL_VDF_PATH = "/home/ubuntu/.local/share/Steam/local.vdf";
  const installWithLogin = (
    h: Harness,
    after: string,
    command: Partial<typeof install> = {},
  ) =>
    Effect.gen(function* () {
      h.fake.state.home[LOCAL_VDF_PATH] = LOCAL_VDF;
      yield* h.installer.install({ ...install, ...command });
      yield* h.tick("0 seconds");
      h.fake.state.home[LOCAL_VDF_PATH] = after;
      steamInstalls(h.fake);
      yield* h.tick("2 seconds");
      expect((yield* h.drain).map((r) => r._tag)).toEqual(["InstallFinished"]);
    });
  const LOCAL_VDF = '"MachineUserConfigStore"\n{\n}\n';

  it("the profile is not uploaded when the Steam login did not change", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* installWithLogin(h, LOCAL_VDF);
        expect(h.fake.state.commits).toEqual([]);
        expect(h.fake.state.calls).not.toContain("store.put u1");
        // Steam дописывает вход при закрытии: сравнивают только после него.
        expect(h.fake.state.calls).toContain(
          "exec cg-install-j1 /usr/local/bin/cg-steam-shutdown",
        );
      }),
    ));

  it("a login token renewed by Steam during the install is saved", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* installWithLogin(h, `${LOCAL_VDF}// renewed`);
        expect(h.fake.state.commits.length).toBe(1);
      }),
    ));

  it("a login seeded for the install is saved even if Steam kept it as is", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* installWithLogin(h, LOCAL_VDF, {
          steamLogin: testSteamLogin(),
        });
        expect(h.fake.state.commits.length).toBe(1);
      }),
    ));

  it("promotes new apps and their dependencies into the library", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        steamInstalls(h.fake);
        // Рантайм pressure-vessel и прочее Steam пишет в upper клиента: в
        // библиотеку оттуда не переносится ничего, даже похожее на игру.
        write(clientUpperOf(h.fake), {
          "ubuntu12_64/steam-runtime-sniper/run": "rt",
          "steamapps/appmanifest_42.acf": installed(42, "Ghost"),
          "steamapps/common/Ghost/x": "x",
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallFinished",
            jobId: "j1",
            sizeBytes: 88382496,
            buildId: "12345",
          },
        ]);
        expect(h.installer.running()).toEqual([]);
        // Steam закрыт штатно, профиль сохранён от базовой версии 7, затем
        // контейнер и тома убраны, и только потом — перенос и scratch.
        expect(
          callsFrom(
            h.fake,
            "exec cg-install-j1 /usr/local/bin/cg-steam-shutdown",
          ),
        ).toEqual([
          "exec cg-install-j1 /usr/local/bin/cg-steam-shutdown",
          // Коллекции Steam.
          "getArchive cg-install-j1 /home/ubuntu/.local/share/Steam/config/loginusers.vdf",
          "exec cg-install-j1 /usr/local/bin/cg-profile-pack --gzip",
          "archiveSize cg-install-j1 /tmp/cg-profile.tar",
          "getArchive cg-install-j1 /tmp/cg-profile.tar",
          "store.put u1",
          "commit profiles/u1/new.cgp",
          "stop cg-install-j1 15",
          ...removedWithScratch.slice(0, 3),
          ...synced,
          ...removedWithScratch.slice(3),
        ]);
        expect(h.fake.state.commits).toEqual([
          {
            userId: "u1",
            baseVersion: 7,
            objectKey: "profiles/u1/new.cgp",
            sizeBytes: bytes("installer-home-tar").length,
            steamLoginSeeded: false,
          },
        ]);
        // Пока тома не удалены (overlay смонтирован), библиотека не менялась.
        expect(h.fake.state.libraryAtRemoveVolume).toEqual([
          ["common/"],
          ["common/"],
        ]);
        expect(tree(h.fake.state.lower)).toEqual(
          [
            `appmanifest_1628350.acf=${installed(1628350, "SteamLinuxRuntime_sniper")}`,
            `appmanifest_736260.acf=${updatedOnLaunch(h.fake.state.manifest)}`,
            "common/",
            "common/Baba Is You/",
            "common/Baba Is You/Chowdren=game",
            "common/Baba Is You/Data/",
            "common/Baba Is You/Data/levels.ld=levels",
            "common/SteamLinuxRuntime_sniper/",
            "common/SteamLinuxRuntime_sniper/run=runtime",
          ].sort(),
        );
        // Оба каталога слоёв убраны одним помощником.
        expect(layerDirsExist(h.fake)).toEqual([false, false]);
        expect(
          h.fake.state.created.find((spec) => spec.name === "cg-i-j1-cleanup")
            ?.entrypoint,
        ).toEqual([
          "rm",
          "-rf",
          join(h.fake.state.scratch, ".install", "j1"),
          join(h.fake.state.installScratch, "j1"),
        ]);
      }),
    ));

  it("never promotes apps already in the library or per-user dirs", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const before = tree(h.fake.state.lower);
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          write(upperOf(h.fake), {
            // Обновление игры, которая уже в библиотеке (Steam сменил ей
            // каталог), и её файлы.
            "appmanifest_1794680.acf": installed(
              1794680,
              "Vampire Survivors 2",
              { buildid: "2" },
            ),
            "common/Vampire Survivors 2/game": "new",
            "common/Vampire Survivors/game": "new",
            "common/Vampire Survivors/extra": "new",
            // Зависимость, которая уже есть в библиотеке (Steam её обновил).
            "appmanifest_1628350.acf": installed(
              1628350,
              "SteamLinuxRuntime_sniper",
              { buildid: "9" },
            ),
            "common/SteamLinuxRuntime_sniper/run": "runtime-v9",
            // Пользовательское и служебное — не переносится никогда.
            "compatdata/736260/pfx/user.reg": "reg",
            "workshop/appworkshop_736260.acf": "ws",
            "shadercache/736260/cache": "sc",
            "common/Steam Controller Configs/42/config.vdf": "cfg",
            "libraryfolders.vdf": "lf",
            // Не докачано.
            "appmanifest_998.acf": acf({
              appid: "998",
              StateFlags: "1026",
              installdir: "Half",
            }),
            "common/Half/part": "x",
            // installdir за пределы common.
            "appmanifest_997.acf": installed(997, ".."),
            // Каталог игры — ссылка, а не каталог.
            "appmanifest_996.acf": installed(996, "Linked"),
            // Манифест не той игры, что в имени файла.
            "appmanifest_995.acf": installed(994, "Other"),
            "common/Other/x": "x",
          });
          symlinkSync(
            join(h.fake.state.root, "elsewhere"),
            join(upperOf(h.fake), "common", "Linked"),
          );
          // Манифест-ссылка не переносится.
          writeFileSync(
            join(h.fake.state.root, "elsewhere.acf"),
            installed(993, "Other"),
          );
          symlinkSync(
            join(h.fake.state.root, "elsewhere.acf"),
            join(upperOf(h.fake), "appmanifest_993.acf"),
          );
          yield* h.tick("2 seconds");
          expect((yield* h.drain).map((r) => r._tag)).toEqual([
            "InstallFinished",
          ]);
          expect(tree(h.fake.state.lower)).toEqual(
            [
              ...before,
              `appmanifest_736260.acf=${updatedOnLaunch(h.fake.state.manifest)}`,
              "common/Baba Is You/",
              "common/Baba Is You/Chowdren=game",
              "common/Baba Is You/Data/",
              "common/Baba Is You/Data/levels.ld=levels",
            ].sort(),
          );
        }),
      {
        setup: (fake) =>
          write(fake.state.lower, {
            "appmanifest_1794680.acf": installed(1794680, "Vampire Survivors"),
            "common/Vampire Survivors/game": "old",
            "appmanifest_1628350.acf": installed(
              1628350,
              "SteamLinuxRuntime_sniper",
            ),
            "common/SteamLinuxRuntime_sniper/run": "runtime-v1",
          }),
      },
    ));

  it("stalled download fails the job and leaves the library untouched", () =>
    run((h) =>
      Effect.gen(function* () {
        const before = tree(h.fake.state.lower);
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "88",
          BytesDownloaded: "44",
        });
        yield* h.tick("2 seconds");
        expect((yield* h.drain).map((r) => r._tag)).toEqual([
          "InstallProgress",
        ]);
        // Частично скачанное лежит в upper — в библиотеку оно не попадёт.
        write(upperOf(h.fake), {
          "common/Baba Is You/Chowdren": "partial",
        });
        yield* h.tick("9 minutes");
        expect(yield* h.drain).toEqual([]);
        yield* h.tick("1 minute");
        expect(yield* h.drain).toEqual([failed(installReasons.stalled)]);
        expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
          removedWithScratch,
        );
        expect(h.fake.state.calls).not.toContain("store.put u1");
        expect(tree(h.fake.state.lower)).toEqual(before);
        expect(layerDirsExist(h.fake)).toEqual([false, false]);
        expect(h.installer.running()).toEqual([]);
      }),
    ));

  it("staging and state changes keep a long install from stalling", () =>
    run((h) =>
      Effect.gen(function* () {
        const manifest = (fields: Record<string, string>) => {
          h.fake.state.manifest = acf({
            appid: "736260",
            BytesToDownload: "88",
            BytesDownloaded: "88",
            BytesToStage: "88",
            ...fields,
          });
        };
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        // Скачано, дальше Steam распаковывает (BytesStaged) и меняет состояние.
        manifest({ StateFlags: "1026", BytesStaged: "0" });
        yield* h.tick("2 seconds");
        yield* h.tick("8 minutes");
        manifest({ StateFlags: "1026", BytesStaged: "40" });
        yield* h.tick("8 minutes");
        manifest({ StateFlags: "1030", BytesStaged: "40" });
        yield* h.tick("8 minutes");
        // Прогресс — только по байтам загрузки; сбоя нет.
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 88,
            bytesTotal: 88,
          },
        ]);
        expect(h.installer.running()).toEqual(["j1"]);
        // Ничего не меняется 10 минут — остановилась.
        yield* h.tick("3 minutes");
        expect(yield* h.drain).toEqual([failed(installReasons.stalled)]);
      }),
    ));

  it("a growing downloading dir keeps the install from stalling while the manifest stands", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        // Как CS2 на Selectel: BytesDownloaded в манифесте весь час 0, растёт только каталог.
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "1000",
          BytesDownloaded: "0",
        });
        const downloading = join(upperOf(h.fake), "downloading", "736260");
        yield* h.tick("2 seconds");
        for (const size of [100, 200, 300]) {
          write(downloading, { "part.bin": "x".repeat(size) });
          yield* h.tick("8 minutes");
        }
        expect(h.installer.running()).toEqual(["j1"]);
        expect((yield* h.drain).map((r) => r._tag)).not.toContain(
          "InstallFailed",
        );
        // Каталог перестал расти — через 10 минут без изменений остановилась.
        yield* h.tick("3 minutes");
        expect(yield* h.drain).toEqual([failed(installReasons.stalled)]);
      }),
    ));

  it("dependency downloads in other manifests keep the install from stalling", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        // Цель ждёт в очереди, пока Steam качает зависимость (свой манифест).
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "88",
          BytesDownloaded: "0",
        });
        const dependency = (bytes: number) => {
          h.fake.state.allManifests = [
            `${STEAMAPPS}/appmanifest_736260.acf:\t"StateFlags"\t\t"1026"`,
            `${STEAMAPPS}/appmanifest_1628350.acf:\t"StateFlags"\t\t"1026"`,
            `${STEAMAPPS}/appmanifest_1628350.acf:\t"BytesDownloaded"\t\t"${bytes}"`,
            "",
          ].join("\n");
        };
        dependency(0);
        yield* h.tick("2 seconds");
        for (const bytes of [10, 20, 30]) {
          yield* h.tick("8 minutes");
          dependency(bytes);
        }
        yield* h.tick("8 minutes");
        // 26 минут без изменений манифеста цели — но зависимость качалась.
        expect((yield* h.drain).map((r) => r._tag)).toEqual([
          "InstallProgress",
        ]);
        expect(h.installer.running()).toEqual(["j1"]);
        // Ещё чуть меньше 2 минут — 10 минут без изменений не прошло.
        yield* h.tick("1 minute");
        expect(yield* h.drain).toEqual([]);
        // Больше ничего не меняется 10 минут — остановилась.
        yield* h.tick("2 minutes");
        expect(yield* h.drain).toEqual([failed(installReasons.stalled)]);
      }),
    ));

  it("install logs progress once a minute with manifest bytes and speed", () => {
    const logs: Array<{ level: string; text: string }> = [];
    const MB = 1024 * 1024;
    const manifest = (h: Harness, bytesDownloaded: number) => {
      h.fake.state.manifest = acf({
        appid: "736260",
        StateFlags: "1026",
        BytesToDownload: String(1000 * MB),
        BytesDownloaded: String(bytesDownloaded),
      });
    };
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          manifest(h, 60 * MB);
          yield* h.tick("1 minute");
          manifest(h, 120 * MB);
          yield* h.tick("1 minute");
          manifest(h, 180 * MB);
          yield* h.tick("1 minute");
          const progress = logs.filter((line) =>
            line.text.includes("Install progress"),
          );
          expect(progress).toHaveLength(3);
          for (const line of progress) {
            expect(line.text).toContain('jobId: "j1"');
            expect(line.text).toContain("appId: 736260");
            expect(line.text).toContain(`bytesPerMinute: ${60 * MB}`);
          }
        }),
      {
        // Манифест с нулевого байта — точка отсчёта для bytesPerMinute уже
        // известна до первого лога (иначе первая строка была бы без скорости).
        setup: (fake) => {
          fake.state.manifest = acf({
            appid: "736260",
            StateFlags: "1026",
            BytesToDownload: String(1000 * MB),
            BytesDownloaded: "0",
          });
        },
        logs,
      },
    );
  });

  it("install progress speed follows the downloading dir when the manifest lags", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          // Манифест на прод-Selectel стоял на нуле, каталог загрузки рос.
          const downloading = join(upperOf(h.fake), "downloading", "736260");
          for (const size of [60, 120, 180]) {
            write(downloading, { "part.bin": "x".repeat(size) });
            yield* h.tick("1 minute");
          }
          const progress = logs.filter((line) =>
            line.text.includes("Install progress"),
          );
          expect(progress).toHaveLength(3);
          for (const line of progress)
            expect(line.text).toContain("bytesPerMinute: 60");
        }),
      {
        setup: (fake) => {
          fake.state.manifest = acf({
            appid: "736260",
            StateFlags: "1026",
            BytesToDownload: "1000",
            BytesDownloaded: "0",
          });
        },
        logs,
      },
    );
  });

  it("stalled install logs last manifest state before abort", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          h.fake.state.manifest = acf({
            appid: "736260",
            StateFlags: "1026",
            BytesToDownload: "88",
            BytesDownloaded: "44",
          });
          yield* h.tick("2 seconds");
          expect((yield* h.drain).map((r) => r._tag)).toEqual([
            "InstallProgress",
          ]);
          yield* h.tick("10 minutes");
          expect(yield* h.drain).toEqual([failed(installReasons.stalled)]);
          const stalled = logs.find((line) =>
            line.text.includes("Install stalled"),
          );
          expect(stalled?.text).toContain('jobId: "j1"');
          expect(stalled?.text).toContain("bytesDownloaded: 44");
          const match = stalled?.text.match(/stalledForSeconds: (\d+)/);
          expect(match).not.toBeNull();
          expect(Number(match?.[1])).toBeGreaterThanOrEqual(600);
        }),
      { logs },
    );
  });

  it("unexpected defect fails the job and removes the installer", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([failed(installReasons.unexpected)]);
          expect(h.fake.state.calls).not.toContain("start cg-install-j1");
          expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
            removedWithScratch,
          );
          expect(h.installer.running()).toEqual([]);
          // Установщик свободен: следующая задача принимается.
          h.fake.state.dieOnStub = false;
          yield* h.installer.install({ ...install, jobId: "j2" });
          yield* h.tick("0 seconds");
          expect(h.installer.running()).toEqual(["j2"]);
          expect(h.fake.state.calls).toContain("start cg-install-j2");
        }),
      {
        setup: (fake) => {
          fake.state.dieOnStub = true;
        },
      },
    ));

  it("installer container that cannot be removed keeps both layer dirs", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          yield* h.installer.cancel("j1");
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([failed(installReasons.cancelled)]);
          // Тома ещё смонтированы контейнером: ни тома, ни каталоги не трогаем.
          expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual([
            "remove cg-install-j1",
          ]);
          expect(layerDirsExist(h.fake)).toEqual([true, true]);
          expect(h.installer.running()).toEqual([]);
        }),
      {
        setup: (fake) => {
          fake.state.failRemove = "cg-install-j1";
        },
      },
    ));

  it("install with less than MIN_FREE_GB free on the install scratch FS fails without touching Docker", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const before = h.fake.state.dockerCalls;
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          expect(installReasons.noSpace).toBe("На сервере закончилось место");
          expect(yield* h.drain).toEqual([failed(installReasons.noSpace)]);
          expect(h.fake.disk.checked).toEqual([h.fake.state.installScratch]);
          expect(h.fake.state.dockerCalls).toBe(before);
          expect(h.installer.running()).toEqual([]);
          // Слой клиента — на SCRATCH_DIR: место проверяется и там.
          h.fake.disk.checked.length = 0;
          h.fake.disk.freeBytes = 1024 * 1024 * 1024 * 1024;
          yield* h.installer.install({ ...install, jobId: "j2" });
          yield* h.tick("0 seconds");
          expect(h.fake.disk.checked).toEqual([
            h.fake.state.installScratch,
            h.fake.state.scratch,
          ]);
          expect(h.installer.running()).toEqual(["j2"]);
        }),
      {
        setup: (fake) => {
          fake.disk.freeBytes = 5 * 1024 * 1024 * 1024 - 1;
        },
        config: { minFreeGb: 5 },
      },
    ));

  it("cancel removes the installer and its scratch", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("2 seconds");
        yield* h.installer.cancel("j1");
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([failed(installReasons.cancelled)]);
        expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
          removedWithScratch,
        );
        expect(layerDirsExist(h.fake)).toEqual([false, false]);
        expect(h.fake.state.calls).not.toContain("store.put u1");
        expect(h.installer.running()).toEqual([]);
        // Неизвестная задача: Docker не трогаем, отвечаем сбоем.
        const before = h.fake.state.dockerCalls;
        yield* h.installer.cancel("j9");
        yield* h.installer.cancel("../x");
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([
          failed(installReasons.cancelled, "j9"),
        ]);
        expect(h.fake.state.dockerCalls).toBe(before);
      }),
    ));

  it("installer container that disappears fails the job", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        h.fake.state.gone = true;
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([failed(installReasons.containerGone)]);
        expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
          removedWithScratch,
        );
      }),
    ));

  it("cancelling right after the container starts still completes and leaves no tail fiber running (Issue #2)", () => {
    const sink = LogSink.make();
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          // Контейнер стартовал, хвосты журналов пошли в опрос — отмена
          // приходит почти сразу после.
          yield* h.tick("0 seconds");
          yield* h.installer.cancel("j1");
          yield* h.tick("2 seconds");
          // Как в «failed install flushes…»: `finish` хвостов читает настоящие
          // файлы, под нагрузкой InstallFailed может прийти на тик позже.
          const reports = [...(yield* h.drain)];
          for (let i = 0; i < 50 && reports.length === 0; i++) {
            yield* h.tick("0 seconds");
            reports.push(...(yield* h.drain));
          }
          expect(reports).toEqual([failed(installReasons.cancelled)]);
          sink.take(100);

          // Слои удалены отменой (`cleanup`), но журнал дописан заново тем же путём: fiber опроса,
          // переживший отмену, прочитал бы эту строку. Они живут в скоупе установки, а не всего
          // `Installer`, и остановлены отменой — строку никто не должен прочитать.
          write(clientUpperOf(h.fake, "j1"), {
            "logs/content_log.txt": "after cancel\n",
          });
          yield* h.tick("5 seconds");

          const steamLines = sink
            .take(100)
            .filter((line) => line.source === "steam");
          expect(steamLines).toEqual([]);
        }),
      { logSink: sink },
    );
  });

  it("connection log that never appears fails as stalled after STALL_TIMEOUT", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          // Тест считает 10 минут — ровно STALL_TIMEOUT.
          expect(Duration.toMillis(STALL_TIMEOUT)).toBe(10 * 60_000);
          h.fake.state.autoLogin = false;
          yield* h.installer.install({
            ...install,
            profile: null,
            steamLogin: testSteamLogin(),
          });
          yield* h.tick("0 seconds");
          yield* h.tick("9 minutes");
          expect(yield* h.drain).toEqual([]);
          yield* h.tick("1 minute");
          expect(yield* h.drain).toEqual([failed(installReasons.stalled)]);
          expect(callsFrom(h.fake, "remove cg-install-j1")).toEqual(
            removedWithScratch,
          );
          // Клиент так и не начал подключаться — это не отказ во входе:
          // предупреждения о посеве нет.
          expect(
            logs.some((line) =>
              line.text.includes("Seeded Steam login was not accepted"),
            ),
          ).toBe(false);
        }),
      { logs },
    );
  });

  it("failed install flushes Steam logs before removing the container", () => {
    const sink = LogSink.make();
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          // Строки появляются в журнале клиента уже после старта контейнера,
          // до того как Installer решит его убрать — `finish` должен их
          // дочитать сам, не дожидаясь следующего опроса раз в секунду.
          write(clientUpperOf(h.fake, "j1"), {
            "logs/content_log.txt": "Log A\nLog B\n",
          });
          // Контейнер исчез — быстрый сбой (containerGone), не стояние
          // STALL_TIMEOUT: не нужно прогонять форкнутый опрос файлов через
          // сотни виртуальных секунд одним прыжком TestClock.
          h.fake.state.gone = true;
          yield* h.tick("2 seconds");
          // `finish` хвостов дочитывает настоящие файлы (node:fs), и под нагрузкой
          // одного тика не хватает, чтобы InstallFailed успел дойти, — тикаем ещё.
          const reports = [...(yield* h.drain)];
          for (let i = 0; i < 50 && reports.length === 0; i++) {
            yield* h.tick("0 seconds");
            reports.push(...(yield* h.drain));
          }
          expect(reports).toEqual([failed(installReasons.containerGone)]);

          const calls = h.fake.state.calls;
          const removeAt = calls.indexOf("remove cg-install-j1");
          const logLinesAt = calls.indexOf(
            "logLines cg-install-j1 follow=false",
          );
          expect(removeAt).toBeGreaterThan(-1);
          expect(logLinesAt).toBeGreaterThan(-1);
          expect(logLinesAt).toBeLessThan(removeAt);

          const steamLines = sink
            .take(100)
            .filter((line) => line.source === "steam");
          expect(steamLines.map((line) => line.message)).toEqual([
            "Log A",
            "Log B",
          ]);
          for (const line of steamLines) {
            expect(line.installJobId).toBe("j1");
            expect(line.stream).toBe("content_log");
          }
        }),
      { logSink: sink },
    );
  });

  it("target that Steam reports installed but did not unpack fails without touching the library", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        steamInstalls(h.fake);
        rmSync(join(upperOf(h.fake), "common", "Baba Is You"), {
          recursive: true,
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([failed(installReasons.promote)]);
        // Зависимость тоже не перенесена: при сбое библиотека не меняется.
        expect(tree(h.fake.state.lower)).toEqual(["common/"]);
        expect(layerDirsExist(h.fake)).toEqual([false, false]);
      }),
    ));

  const RUNTIME = "SteamLinuxRuntime_4";
  const runtimeAt = (buildid: string) =>
    installed(4183110, RUNTIME, { buildid });
  const slotOf = (h: Harness) =>
    join(h.fake.state.scratch, ".tools/a/Steam/steamapps");
  /** Активный слот с рантаймом Proton сборки 50. */
  const withSlot = (fake: Harness["fake"]) => {
    const tools = join(fake.state.scratch, ".tools");
    write(tools, {
      active: "a",
      "a/mask/common/keep": "",
      "a/Steam/steamapps/appmanifest_4183110.acf": runtimeAt("50"),
      [`a/Steam/steamapps/common/${RUNTIME}/run`]: "slot",
    });
  };

  it("tools of the slot are under the install and are not promoted", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          const apps = h.fake.state.volumes.find(
            (volume) => volume.name === "cg-i-j1-apps",
          );
          expect(apps?.overlay.lower.slice(0, 2)).toEqual([
            slotOf(h),
            join(h.fake.state.scratch, ".tools/a/mask"),
          ]);
          expect(apps?.labels).toMatchObject({ "cg.tools": "a" });
          steamInstalls(h.fake);
          // Steam обновил рантайм: в upper — только изменённые файлы.
          write(upperOf(h.fake), {
            "appmanifest_4183110.acf": runtimeAt("60"),
            [`common/${RUNTIME}/changed`]: "part",
          });
          yield* h.tick("2 seconds");
          expect((yield* h.drain).map((report) => report._tag)).toEqual([
            "InstallFinished",
          ]);
          const library = tree(h.fake.state.lower);
          expect(library).toContain("common/Baba Is You/");
          expect(library).toContain("common/SteamLinuxRuntime_sniper/");
          expect(library.filter((path) => path.includes(RUNTIME))).toEqual([]);
        }),
      { setup: withSlot },
    ));

  it("shared install downloads its own tools", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(sharedInstall());
          yield* h.tick("0 seconds");
          const apps = h.fake.state.volumes.find(
            (volume) => volume.name === "cg-i-j1-apps",
          );
          expect(apps?.overlay.lower).not.toContain(slotOf(h));
        }),
      { shared: true, setup: withSlot },
    ));

  for (const [title, buildid, copyExit, kept] of [
    ["is kept for the tools slot", "60", 0, true],
    ["of the same build is left alone", "50", 0, false],
    ["that failed to copy does not fail the install", "60", 1, false],
  ] as const)
    it(`Proton runtime update ${title}`, () =>
      run(
        (h) =>
          Effect.gen(function* () {
            yield* h.installer.install(install);
            yield* h.tick("0 seconds");
            steamInstalls(h.fake);
            h.fake.state.runtime = runtimeAt(buildid);
            h.fake.state.runtimeCopyExit = copyExit;
            yield* h.tick("2 seconds");
            expect((yield* h.drain).map((report) => report._tag)).toEqual([
              "InstallFinished",
            ]);
            const copy = h.fake.state.calls.findIndex((call) =>
              call.startsWith("copyRuntime"),
            );
            expect(copy >= 0).toBe(buildid === "60");
            // Копия снимается, пока overlay смонтирован: в upper рантайм не целиком.
            if (copy >= 0)
              expect(copy).toBeLessThan(
                h.fake.state.calls.indexOf("stop cg-install-j1 15"),
              );
            const runtime = join(h.fake.state.installScratch, ".kept-tools");
            expect(existsSync(runtime)).toBe(kept);
            if (kept)
              expect(tree(runtime)).toEqual([
                `appmanifest_4183110.acf=${runtimeAt("60")}`,
                "common/",
                `common/${RUNTIME}/`,
                `common/${RUNTIME}/run=whole`,
              ]);
            expect(tree(h.fake.state.lower)).toContain(
              `common/${RUNTIME}/run=library`,
            );
          }),
        {
          setup: (fake) =>
            write(fake.state.lower, {
              "appmanifest_4183110.acf": runtimeAt("50"),
              [`common/${RUNTIME}/run`]: "library",
            }),
        },
      ));

  it("a stale prefix template does not hold the install", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          expect(h.fake.state.calls).not.toContain("templates.ensure 736260");
          expect((yield* h.drain).map((report) => report._tag)).toEqual([
            "InstallFinished",
          ]);
        }),
      {
        setup: (fake) =>
          write(fake.state.lower, {
            "compatdata/736260/cg-template": "old-build\n",
          }),
        templates: () => Effect.never,
      },
    ));

  it("a game with a broken Linux version is installed for Windows", () =>
    run((h) =>
      Effect.gen(function* () {
        const seeded = () =>
          h.fake.state.put.flatMap(
            ({ tar }) => findTarEntry(tar, "config.vdf") ?? [],
          );
        yield* h.installer.install({ ...install, appId: 203160 });
        yield* h.tick("0 seconds");
        expect(new TextDecoder().decode(seeded()[0])).toMatch(
          /"203160"\s*{\s*"name"\s*"proton_experimental"/,
        );
        // Манифест цели ставится после: по нему Steam сразу выбирает версию.
        const { calls } = h.fake.state;
        expect(
          calls.indexOf("putArchive cg-install-j1 /home/ubuntu"),
        ).toBeLessThan(calls.indexOf(`putArchive cg-install-j1 ${STEAMAPPS}`));
      }),
    ));

  it("nothing to promote: the slow flush to disk is skipped", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          expect((yield* h.drain).map((report) => report._tag)).toEqual([
            "InstallFinished",
          ]);
          expect(h.fake.state.calls).not.toContain("start cg-i-j1-sync");
        }),
      {
        setup: (fake) =>
          write(fake.state.lower, {
            "appmanifest_736260.acf": installed(736260, "Baba Is You"),
            "appmanifest_1628350.acf": installed(
              1628350,
              "SteamLinuxRuntime_sniper",
            ),
          }),
      },
    ));

  it("finished install asks for the prefix template before InstallFinished", () => {
    const logs: Array<{ level: string; text: string }> = [];
    let libraryAtEnsure: Array<string> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          expect(callsFrom(h.fake, "removeVolume cg-i-j1-client")).toEqual([
            "removeVolume cg-i-j1-client",
            "removeVolume cg-i-j1-apps",
            ...synced,
            "templates.ensure 736260",
            "remove cg-i-j1-cleanup",
            "create cg-i-j1-cleanup",
            "start cg-i-j1-cleanup",
            "wait cg-i-j1-cleanup",
            "remove cg-i-j1-cleanup",
          ]);
          // Манифест цели уже перенесён в библиотеку, когда спрашивают шаблон.
          expect(libraryAtEnsure).toContain(
            `appmanifest_736260.acf=${updatedOnLaunch(h.fake.state.manifest)}`,
          );
          expect(yield* h.drain).toEqual([
            {
              _tag: "InstallFinished",
              jobId: "j1",
              sizeBytes: 88382496,
              buildId: "12345",
            },
          ]);
          const finished = logs.find((line) =>
            line.text.includes("Install finished"),
          );
          expect(finished?.text).toContain('prefixTemplate: "built"');
        }),
      {
        logs,
        templates: (_appId, fake) =>
          Effect.sync(() => {
            libraryAtEnsure = tree(fake.state.lower);
            return "built" as const;
          }),
      },
    );
  });

  it("slow template build does not hold InstallFinished longer than 2 minutes", () => {
    const logs: Array<{ level: string; text: string }> = [];
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          expect(h.fake.state.calls).toContain("templates.ensure 736260");
          yield* h.tick("119 seconds");
          expect(yield* h.drain).toEqual([]);
          expect(h.installer.running()).toEqual(["j1"]);
          yield* h.tick("1 second");
          expect(yield* h.drain).toEqual([
            {
              _tag: "InstallFinished",
              jobId: "j1",
              sizeBytes: 88382496,
              buildId: "12345",
            },
          ]);
          expect(h.installer.running()).toEqual([]);
          expect(layerDirsExist(h.fake)).toEqual([false, false]);
          const finished = logs.find((line) =>
            line.text.includes("Install finished"),
          );
          expect(finished?.text).toContain('prefixTemplate: "pending"');
        }),
      { logs, templates: () => Effect.never },
    );
  });

  it("failed install does not ask for a template", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          rmSync(join(upperOf(h.fake), "common", "Baba Is You"), {
            recursive: true,
          });
          yield* h.tick("2 seconds");
          expect(yield* h.drain).toEqual([failed(installReasons.promote)]);
          expect(h.fake.state.calls).not.toContain("templates.ensure 736260");
        }),
      { templates: () => Effect.succeed("built") },
    ));
});

/** Этапы `InstallStage` из отчётов (остальные отбрасываются). */
const stagesOf = (reports: ReadonlyArray<AgentReport>) =>
  reports.flatMap((report) =>
    report._tag === "InstallStage" ? [[report.jobId, report.stage]] : [],
  );

describe("Installer stages", () => {
  it("reports preparing, login, library, downloading, moving in order", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        // Контейнер поднят и клиент сразу вошёл (autoLogin): Steam готовит
        // загрузку, размера у цели ещё нет.
        expect(stagesOf(yield* h.drainAll)).toEqual([
          ["j1", "preparing"],
          ["j1", "login"],
          ["j1", "library"],
        ]);
        // Steam начал обновление цели: размер загрузки известен.
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "88",
          BytesDownloaded: "0",
        });
        yield* h.tick("2 seconds");
        expect(stagesOf(yield* h.drainAll)).toEqual([["j1", "downloading"]]);
        steamInstalls(h.fake);
        yield* h.tick("2 seconds");
        expect(stagesOf(yield* h.drainAll)).toEqual([["j1", "moving"]]);
      }),
    ));

  it("reports components with dependency progress before the game download", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        yield* h.drainAll;
        // Steam сначала ставит Steam Linux Runtime (свой манифест): загрузка,
        // затем распаковка; у цели размера ещё нет.
        const dependency = (fields: Record<string, string>) => {
          h.fake.state.allManifests = [
            `${STEAMAPPS}/appmanifest_736260.acf:\t"StateFlags"\t\t"1026"`,
            ...Object.entries(fields).map(
              ([key, value]) =>
                `${STEAMAPPS}/appmanifest_1070560.acf:\t"${key}"\t\t"${value}"`,
            ),
            "",
          ].join("\n");
        };
        dependency({
          StateFlags: "1026",
          BytesToDownload: "100",
          BytesDownloaded: "40",
          BytesToStage: "300",
          BytesStaged: "0",
        });
        yield* h.tick("2 seconds");
        // Процент компонентов — загрузка и распаковка вместе: 40 из 400.
        expect(yield* h.drainAll).toEqual([
          { _tag: "InstallStage", jobId: "j1", stage: "components" },
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 40,
            bytesTotal: 400,
          },
        ]);
        dependency({
          StateFlags: "1026",
          BytesToDownload: "100",
          BytesDownloaded: "100",
          BytesToStage: "300",
          BytesStaged: "200",
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drainAll).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 300,
            bytesTotal: 400,
          },
        ]);
        // Компонент встал (StateFlags 4) — остаётся в сумме: 100 %, а не пусто.
        dependency({
          StateFlags: "4",
          BytesToDownload: "100",
          BytesDownloaded: "100",
          BytesToStage: "300",
          BytesStaged: "300",
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drainAll).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 400,
            bytesTotal: 400,
          },
        ]);
        // Пошла загрузка игры: свой этап и свой счёт байтов с нуля.
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "88",
          BytesDownloaded: "0",
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drainAll).toEqual([
          { _tag: "InstallStage", jobId: "j1", stage: "downloading" },
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 0,
            bytesTotal: 88,
          },
        ]);
      }),
    ));

  it("ignores components installed before this job", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        yield* h.drainAll;
        // Манифест Proton из общей библиотеки: давно стоит, байты остались.
        h.fake.state.allManifests = [
          `${STEAMAPPS}/appmanifest_1493710.acf:\t"StateFlags"\t\t"4"`,
          `${STEAMAPPS}/appmanifest_1493710.acf:\t"BytesToDownload"\t\t"500"`,
          `${STEAMAPPS}/appmanifest_1493710.acf:\t"BytesDownloaded"\t\t"500"`,
          "",
        ].join("\n");
        for (let i = 0; i < 3; i++) yield* h.tick("2 seconds");
        expect(yield* h.drainAll).toEqual([]);
      }),
    ));

  it("stays in library while the target has no download size", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        yield* h.drainAll;
        // Steam записал манифест цели, но загрузку ещё не посчитал
        // (данные библиотеки, общие компоненты Windows).
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "0",
          BytesDownloaded: "0",
        });
        for (let i = 0; i < 5; i++) yield* h.tick("2 seconds");
        expect(stagesOf(yield* h.drainAll)).toEqual([]);
      }),
    ));

  it("goes from library straight to moving when the size never showed up", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        yield* h.drainAll;
        steamInstalls(h.fake);
        yield* h.tick("2 seconds");
        expect(stagesOf(yield* h.drainAll)).toEqual([["j1", "moving"]]);
      }),
    ));

  it("reports login before a slow Steam logon, library only after it", () =>
    run((h) =>
      Effect.gen(function* () {
        h.fake.state.autoLogin = false;
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        expect(stagesOf(yield* h.drainAll)).toEqual([
          ["j1", "preparing"],
          ["j1", "login"],
        ]);
        h.fake.state.connectionLog += LOGGED_ON;
        yield* h.tick("2 seconds");
        expect(stagesOf(yield* h.drainAll)).toEqual([["j1", "library"]]);
      }),
    ));
});

describe("Installer download progress", () => {
  it("uses downloading bytes when they are ahead of the manifest", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "100",
          BytesDownloaded: "10",
        });
        write(join(upperOf(h.fake), "downloading", "736260"), {
          "part.bin": "x".repeat(40),
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 40,
            bytesTotal: 100,
          },
        ]);
      }),
    ));

  it("measures unpacked files against the unpacked size", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        // Deadlock: 15 ГБ загрузки распаковываются в 39 ГБ. На диске уже больше, чем
        // весит вся загрузка, а готова только половина.
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "100",
          BytesDownloaded: "1",
          BytesToStage: "250",
          BytesStaged: "1",
        });
        write(join(upperOf(h.fake), "downloading", "736260"), {
          "part.bin": "x".repeat(125),
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 50,
            bytesTotal: 100,
          },
        ]);
      }),
    ));

  it("never decreases and never exceeds the total", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        const downloading = join(upperOf(h.fake), "downloading", "736260");
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "100",
          BytesDownloaded: "10",
        });
        // Каталог «downloading» уже больше общего размера (временно, до
        // перезаписи манифеста Steam) — отчёт не должен превысить total.
        write(downloading, { "part.bin": "x".repeat(140) });
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 100,
            bytesTotal: 100,
          },
        ]);
        // Файлы ушли из «downloading» (например, Steam их переместил), а
        // манифест отстаёт — отчёт не должен уменьшиться.
        rmSync(downloading, { recursive: true, force: true });
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "100",
          BytesDownloaded: "50",
        });
        yield* h.tick("2 seconds");
        expect(yield* h.drain).toEqual([]);
      }),
    ));

  it("caps at a shrinking total even though reports never decrease otherwise", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        // Steam поднял процент (без downloading-каталога — тут он не при чём).
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "100",
          BytesDownloaded: "90",
        });
        yield* h.tick("2 seconds");
        // Steam пересчитал зависимости: BytesToDownload и BytesDownloaded
        // оба упали. «Не меньше прежнего» не должно вытолкнуть отчёт за
        // новый total — предел побеждает плавность.
        h.fake.state.manifest = acf({
          appid: "736260",
          StateFlags: "1026",
          BytesToDownload: "50",
          BytesDownloaded: "40",
        });
        yield* h.tick("2 seconds");
        const reports = (yield* h.drain).filter(
          (r): r is Extract<AgentReport, { _tag: "InstallProgress" }> =>
            r._tag === "InstallProgress",
        );
        expect(reports.map((r) => [r.bytesDownloaded, r.bytesTotal])).toEqual([
          [90, 100],
          [50, 50],
        ]);
        for (const r of reports)
          expect(r.bytesDownloaded).toBeLessThanOrEqual(r.bytesTotal);
      }),
    ));
});

/** Proton Experimental и его рантайм — то, что `readProtonTool` ищет в библиотеке. */
const PROTON_BUILD = "1791989105 experimental-11.0-20261014";
const TOOL_MANIFEST = '"manifest"\n{\n  "require_tool_appid" "1628350"\n}\n';
const PROTON_MANIFEST = installed(1493710, "Proton - Experimental", {
  buildid: "900",
});
const SNIPER_MANIFEST = installed(1628350, "SteamLinuxRuntime_sniper");
const SOLDIER = "runtimes/1391110/5";

/** Слои установки `j1` без отчётов `InstallStage`, но с порядком этапов. */
const sharedStages = (reports: ReadonlyArray<AgentReport>) =>
  reports.flatMap((report) =>
    report._tag === "InstallStage"
      ? [report.stage]
      : report._tag === "InstallNeedsSpace"
        ? [`needs ${report.sizeBytes}`]
        : [],
  );

/** Локальная библиотека без игр и рантаймов (пустые служебные каталоги не в счёт). */
const appsIn = (lower: string) =>
  tree(lower).filter((path) => path !== "common/" && path !== "compatdata/");

describe("Installer shared library", () => {
  it("steam shared install waits for PublishInstall before copying", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(sharedInstall());
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          const needed = bytesOf(
            updatedOnLaunch(h.fake.state.manifest),
            "game",
            "levels",
            SNIPER_MANIFEST,
            "runtime",
          );
          const reports = yield* h.drainAll;
          expect(sharedStages(reports).slice(-3)).toEqual([
            "moving",
            "space",
            `needs ${needed}`,
          ]);
          // До разрешения оркестратора в хранилище ничего не пишется.
          expect(tree(h.fake.state.shared)).toEqual([".cg-library="]);
          expect(h.installer.running()).toEqual(["j1"]);
          // Чужая задача и повтор не мешают.
          yield* h.installer.publish("j2");
          yield* h.tick("0 seconds");
          expect(yield* h.drainAll).toEqual([]);
          yield* h.installer.publish("j1");
          yield* h.installer.publish("j1");
          yield* h.tick("0 seconds");
          const finished = yield* h.drainAll;
          expect(sharedStages(finished)).toEqual(["publishing"]);
          expect(finished.filter((r) => r._tag !== "InstallStage")).toEqual([
            {
              _tag: "InstallFinished",
              jobId: "j1",
              sizeBytes: bytesOf(
                updatedOnLaunch(h.fake.state.manifest),
                "game",
                "levels",
              ),
              buildId: "12345",
              shared: {
                path: "games/736260/12345",
                prefix: null,
                runtimes: [
                  {
                    appId: 1628350,
                    buildId: "1",
                    path: "runtimes/1628350/1",
                    sizeBytes: bytesOf(SNIPER_MANIFEST, "runtime"),
                  },
                ],
              },
            },
          ]);
          expect(h.installer.running()).toEqual([]);
          yield* h.installer.publish("j1");
          expect(yield* h.drainAll).toEqual([]);
        }),
      { shared: true },
    ));

  it("steam shared install publishes runtimes separately and clears local copies", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(sharedInstall([SOLDIER]));
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          write(upperOf(h.fake), {
            "common/SteamLinuxRuntime_sniper/_v2-entry-point": "entry",
            "appmanifest_1493710.acf": PROTON_MANIFEST,
            "common/Proton - Experimental/version": `${PROTON_BUILD}\n`,
            "common/Proton - Experimental/toolmanifest.vdf": TOOL_MANIFEST,
            "common/Proton - Experimental/proton": "py",
            // Steam тронул рантайм из хранилища: в upper — его копия частями.
            "appmanifest_1391110.acf": installed(
              1391110,
              "SteamLinuxRuntime_soldier",
              { buildid: "6" },
            ),
            "common/SteamLinuxRuntime_soldier/partial": "copied-up",
          });
          yield* h.tick("2 seconds");
          const versionBytes = bytesOf(
            updatedOnLaunch(h.fake.state.manifest),
            "game",
            "levels",
            `${PROTON_BUILD}\n`,
            "reg",
          );
          const protonBytes = bytesOf(
            PROTON_MANIFEST,
            `${PROTON_BUILD}\n`,
            TOOL_MANIFEST,
            "py",
          );
          const sniperBytes = bytesOf(SNIPER_MANIFEST, "runtime", "entry");
          // Место — под версию и оба рантайма; копия soldier из upper не в счёт.
          expect(yield* h.drain).toEqual([
            {
              _tag: "InstallNeedsSpace",
              jobId: "j1",
              sizeBytes: versionBytes + protonBytes + sniperBytes,
            },
          ]);
          yield* h.installer.publish("j1");
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "InstallFinished",
              jobId: "j1",
              sizeBytes: versionBytes,
              buildId: "12345",
              shared: {
                path: "games/736260/12345",
                prefix: {
                  path: "games/736260/12345/prefix",
                  protonBuild: PROTON_BUILD,
                },
                runtimes: [
                  {
                    appId: 1493710,
                    buildId: "900",
                    path: "runtimes/1493710/900",
                    sizeBytes: protonBytes,
                  },
                  {
                    appId: 1628350,
                    buildId: "1",
                    path: "runtimes/1628350/1",
                    sizeBytes: sniperBytes,
                  },
                ],
              },
            },
          ]);
          // Рантаймы хранилища — нижние слои установки (папка `steamapps`).
          expect(
            h.fake.state.volumes.find((v) => v.name === "cg-i-j1-apps")?.overlay
              .lower,
          ).toEqual([
            h.fake.state.lower,
            join(h.fake.state.shared, SOLDIER, "steamapps"),
          ]);
          const shared = h.fake.state.shared;
          expect(tree(join(shared, "games/736260/12345"))).toEqual([
            "prefix/",
            "prefix/compatdata/",
            "prefix/compatdata/736260/",
            `prefix/compatdata/736260/cg-template=${PROTON_BUILD}\n`,
            "prefix/compatdata/736260/system.reg=reg",
            "steamapps/",
            `steamapps/appmanifest_736260.acf=${updatedOnLaunch(h.fake.state.manifest)}`,
            "steamapps/common/",
            "steamapps/common/Baba Is You/",
            "steamapps/common/Baba Is You/Chowdren=game",
            "steamapps/common/Baba Is You/Data/",
            "steamapps/common/Baba Is You/Data/levels.ld=levels",
          ]);
          expect(tree(join(shared, "runtimes/1628350/1"))).toEqual([
            "steamapps/",
            `steamapps/appmanifest_1628350.acf=${SNIPER_MANIFEST}`,
            "steamapps/common/",
            "steamapps/common/SteamLinuxRuntime_sniper/",
            "steamapps/common/SteamLinuxRuntime_sniper/_v2-entry-point=entry",
            "steamapps/common/SteamLinuxRuntime_sniper/run=runtime",
          ]);
          expect(
            tree(join(shared, "runtimes/1493710/900/steamapps/common")),
          ).toEqual([
            "Proton - Experimental/",
            `Proton - Experimental/proton=py`,
            `Proton - Experimental/toolmanifest.vdf=${TOOL_MANIFEST}`,
            `Proton - Experimental/version=${PROTON_BUILD}\n`,
          ]);
          // Скопированное вверх из рантайма хранилища не публикуется и не
          // переносится в библиотеку: оно уходит вместе со scratch.
          expect(readdirSync(join(shared, "runtimes/1391110"))).toEqual(["5"]);
          expect(tree(join(shared, SOLDIER))).toEqual([
            "steamapps/",
            "steamapps/common/",
            "steamapps/common/SteamLinuxRuntime_soldier/",
            "steamapps/common/SteamLinuxRuntime_soldier/run=soldier",
          ]);
          expect(appsIn(h.fake.state.lower)).toEqual([]);
          const staging = join(shared, "staging");
          expect(existsSync(staging) ? readdirSync(staging) : []).toEqual([]);
          expect(layerDirsExist(h.fake)).toEqual([false, false]);
        }),
      {
        shared: true,
        setup: (fake) =>
          write(join(fake.state.shared, SOLDIER), {
            "steamapps/common/SteamLinuxRuntime_soldier/run": "soldier",
          }),
        templates: (appId, fake) =>
          Effect.sync(() => {
            write(join(fake.state.lower, "compatdata", String(appId)), {
              "cg-template": `${PROTON_BUILD}\n`,
              "system.reg": "reg",
            });
            return "built" as const;
          }),
      },
    ));

  it("parts of other apps are published inside the version of the game", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(sharedInstall());
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          const part = (appId: number) =>
            installed(appId, "Episodes", { StateFlags: "68" });
          write(upperOf(h.fake), {
            "appmanifest_736260.acf": (h.fake.state.manifest ?? "").replace(
              /\}\n$/,
              '\t"SharedDepots"\n\t{\n\t\t"380"\t\t"380"\n\t\t"420"\t\t"420"\n\t}\n}\n',
            ),
            "appmanifest_380.acf": part(380),
            "appmanifest_420.acf": part(420),
            "common/Episodes/ep.vpk": "episodes",
          });
          yield* h.tick("2 seconds");
          yield* h.installer.publish("j1");
          yield* h.tick("0 seconds");
          const finished = (yield* h.drainAll).find(
            (report) => report._tag === "InstallFinished",
          );
          expect(
            finished?.shared?.runtimes.map((runtime) => runtime.appId),
          ).toEqual([1628350]);
          const version = join(
            h.fake.state.shared,
            "games/736260/12345/steamapps",
          );
          expect(readdirSync(version).sort()).toEqual([
            "appmanifest_380.acf",
            "appmanifest_420.acf",
            "appmanifest_736260.acf",
            "common",
          ]);
          expect(tree(join(version, "common/Episodes"))).toEqual([
            "ep.vpk=episodes",
          ]);
          expect(appsIn(h.fake.state.lower)).toEqual([]);
        }),
      { shared: true },
    ));

  it("waiting for space does not trip the stall watchdog", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(sharedInstall());
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          expect((yield* h.drain).map((report) => report._tag)).toEqual([
            "InstallNeedsSpace",
          ]);
          yield* h.tick(Duration.sum(STALL_TIMEOUT, Duration.minutes(20)));
          expect(yield* h.drain).toEqual([]);
          expect(h.installer.running()).toEqual(["j1"]);
          yield* h.installer.publish("j1");
          yield* h.tick("0 seconds");
          expect((yield* h.drain).map((report) => report._tag)).toEqual([
            "InstallFinished",
          ]);
        }),
      { shared: true },
    ));

  it("cancel while waiting for space fails the job and clears local copies", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(sharedInstall());
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          expect((yield* h.drain).map((report) => report._tag)).toEqual([
            "InstallNeedsSpace",
          ]);
          yield* h.installer.cancel("j1");
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([failed(installReasons.cancelled)]);
          expect(h.installer.running()).toEqual([]);
          expect(appsIn(h.fake.state.lower)).toEqual([]);
          expect(tree(h.fake.state.shared)).toEqual([".cg-library="]);
          expect(layerDirsExist(h.fake)).toEqual([false, false]);
        }),
      { shared: true },
    ));

  it("storage lost before copying fails with publish and clears local copies", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(sharedInstall());
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          yield* h.drain;
          rmSync(join(h.fake.state.shared, ".cg-library"));
          yield* h.installer.publish("j1");
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([failed(installReasons.publish)]);
          expect(appsIn(h.fake.state.lower)).toEqual([]);
          expect(tree(h.fake.state.shared)).toEqual([]);
          expect(layerDirsExist(h.fake)).toEqual([false, false]);
        }),
      { shared: true },
    ));

  it("shared install without a ready storage fails before touching Docker", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          rmSync(join(h.fake.state.shared, ".cg-library"));
          yield* h.installer.install(sharedInstall());
          yield* h.tick("0 seconds");
          expect(yield* h.drainAll).toEqual([failed(installReasons.publish)]);
          expect(h.fake.state.calls).not.toContain("create cg-install-j1");
          expect(h.installer.running()).toEqual([]);
        }),
      { shared: true },
    ));

  it("shared install on an agent without SHARED_LIBRARY_DIR fails", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(sharedInstall());
        yield* h.tick("0 seconds");
        expect(yield* h.drainAll).toEqual([failed(installReasons.publish)]);
        expect(h.fake.state.calls).not.toContain("create cg-install-j1");
      }),
    ));

  it("local mode install unchanged", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          const reports = yield* h.drainAll;
          expect(sharedStages(reports)).not.toContain("space");
          expect(sharedStages(reports)).not.toContain("publishing");
          expect(reports.filter((r) => r._tag !== "InstallStage")).toEqual([
            {
              _tag: "InstallFinished",
              jobId: "j1",
              sizeBytes: 88382496,
              buildId: "12345",
            },
          ]);
          expect(tree(h.fake.state.shared)).toEqual([".cg-library="]);
          expect(tree(h.fake.state.lower)).toContain(
            "common/Baba Is You/Chowdren=game",
          );
        }),
      { shared: true },
    ));

  it("cancel before awaitSpace doesn't emit space or InstallNeedsSpace", () => {
    const templateBlock = { deferred: Deferred.makeUnsafe<void>() };
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(sharedInstall());
          yield* h.tick("0 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          // `templates` заблокированы: `moving` уже был, до ожидания места не дошли.
          const beforeCancelReports = yield* h.drainAll;
          const beforeCancel = beforeCancelReports.flatMap((r) =>
            r._tag === "InstallStage" ? [r.stage] : [],
          );
          expect(beforeCancel).toContain("moving");
          expect(beforeCancel).not.toContain("space");
          yield* h.installer.cancel("j1");
          // Снимаем блокировку, чтобы дойти до проверки отмены в ожидании места.
          yield* Deferred.succeed(templateBlock.deferred, undefined);
          yield* h.tick("0 seconds");
          // Проверка отмены в начале ожидания места: этапа `space` нет, задача сразу проваливается.
          const afterCancel = (yield* h.drainAll).map((r) => r._tag);
          expect(afterCancel).not.toContain("space");
          expect(afterCancel).toEqual(["InstallFailed"]);
          expect(h.installer.running()).toEqual([]);
        }),
      {
        shared: true,
        templates: () =>
          Deferred.await(templateBlock.deferred).pipe(
            Effect.as("skipped" as const),
          ),
      },
    );
  });
});
