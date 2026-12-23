// Общая обвязка тестов SessionSupervisor: фейковые Docker, хранилище профилей и
// оркестратор, запуск супервизора под TestClock и помощники проверок.
import { expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCommand, AgentReport, ProfileCommit } from "@cg/rpc";
import {
  Context,
  Deferred,
  type Duration,
  Effect,
  Layer,
  Logger,
  Queue,
  Redacted,
  References,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { AgentConfig, type AgentConfigValues } from "../../src/config";
import {
  type ContainerInfo,
  type ContainerSpec,
  DockerClient,
  DockerError,
  type DockerClientShape,
  type DockerLogLine,
  type OverlayVolumeSpec,
} from "../../src/DockerClient";
import { LogSink, type LogSinkShape } from "../../src/logs/LogSink";
import { PACK_OUTPUT } from "../../src/profile/HomeProfile";
import {
  ProfileCommitError,
  ProfileCommitter,
} from "../../src/profile/ProfileCommitter";
import {
  ProfileStore,
  ProfileStoreError,
} from "../../src/profile/ProfileStore";
import {
  CLOUD_LOG,
  commands,
  SessionSupervisor,
  type SessionSupervisorShape,
} from "../../src/SessionSupervisor";
import {
  GPU_FACTS_FILE,
  HOME_GATE_FILE,
  HOME_GATE_LABEL,
} from "../../src/supervisor/constants";
import { DiskSpaceError, FreeSpace } from "../../src/DiskSpace";
import { PrefixTemplates } from "../../src/PrefixTemplate";
import { CONNECTION_LOG } from "../../src/steam/connectionLog";
import { ShareCommand, type ShareCommandShape } from "../../src/SharedLibrary";
import { TunnelUpstream } from "../../src/TunnelClient";
import { defaultHostProbe, HostProbe } from "../../src/WorkerMonitor";
import { tarOfFile, testConfig, unusedDocker } from "../fakes";

export const bytes = (text: string) => new TextEncoder().encode(text);

export const fixture = (name: string) =>
  readFileSync(
    new URL(`../fixtures/steam-logs/${name}`, import.meta.url),
    "utf8",
  );

/** Строка принятого входа (снято с живого клиента на brofrong). */
export const LOGGED_ON = fixture("connection_log_logged_on.txt");
/** Клиент попытался войти, но сервер вход не принял. */
export const WAITING_FOR_CREDENTIALS = fixture("connection_log_waiting.txt");

export const MiB = 2 ** 20;

/** Строка `nvidia-smi` (`NVIDIA_SMI_ARGS`) с занятой памятью и загрузкой GPU. */
export const smiLine = (usedMib: number, util: number) =>
  `NVIDIA GeForce GTX 1650 SUPER, 4096, ${usedMib}, ${util}, 0, 40, 550.163.01\n`;

/** `nvidia-smi -q -x -d PIDS` с процессами `[pid, тип, МиБ]`. */
export const gpuProcessesXml = (
  processes: ReadonlyArray<readonly [number, string, number]>,
) =>
  [
    "<nvidia_smi_log>",
    '<gpu id="00000000:07:00.0">',
    "<processes>",
    ...processes.map(
      ([pid, type, mib]) =>
        `<process_info><pid>${pid}</pid><type>${type}</type><process_name>p${pid}</process_name><used_memory>${mib} MiB</used_memory></process_info>`,
    ),
    "</processes>",
    "</gpu>",
    "</nvidia_smi_log>",
  ].join("\n");

/** Ошибка dockerd, когда процесс контейнера висит в D-состоянии. */
export const hung = (operation: string) =>
  new DockerError({
    operation,
    status: 500,
    message: "tried to kill container, but did not receive an exit event",
  });

/** Фейковый dockerd, хранилище профилей и оркестратор: состояние и общий журнал вызовов. */
export const makeFake = () => {
  const scratch = mkdtempSync(join(tmpdir(), "cg-supervisor-"));
  const state = {
    scratch,
    calls: [] as string[],
    /**
     * Все вызовы `exec` без разбора (в отличие от `calls` — туда попадают
     * только отдельные команды). Нужен, чтобы проверить: в аргументах
     * `docker exec` нигде не промелькнул главный ключ Selkies (защищённая
     * сессия передаёт его только через `$SELKIES_MASTER_TOKEN` в окружении
     * контейнера, читает его там же, внутри `sh -c`, — не как литерал).
     */
    execCalls: [] as Array<ReadonlyArray<string>>,
    created: [] as ContainerSpec[],
    /** Selkies отвечает на /api/status. */
    selkies: true,
    /** Процесс игры жив (pgrep). */
    game: false,
    /**
     * Сессия своей игры: pgrep, pkill и `cg-session-stage` отвечают только на
     * команды своей игры (обёртка `cg-game-exit /opt/cg-game/run`, `--own`).
     */
    ownGame: false,
    /** Число подсчётов маркеров облака (`grep`; в `calls` не пишутся). */
    cloudChecks: 0,
    /** `pkill` закрывает игру сразу (нет — игра выходит, когда тест скажет). */
    pkillKills: true,
    /** Законченных выгрузок по выходу игры в cloud_log.txt. */
    cloud: 0,
    /** Steam начал выгрузку по выходу игры и ещё не закончил. */
    cloudUploading: false,
    /** Чем кончаются выгрузки. */
    cloudResult: "Upload complete, result OK",
    /** Игра пережила `cg-game-close` (код 1). */
    closeFails: false,
    logs: "",
    failCreate: false,
    /** Контейнер исчез: exec отвечает 409. */
    gone: false,
    existing: [] as ContainerInfo[],
    /** Контейнеры-помощники (`cg.helper`), оставшиеся с прошлого запуска. */
    helpers: [] as ContainerInfo[],
    /** Ответы `inspect` по имени контейнера (нет — контейнера нет). */
    inspected: {} as Record<string, ContainerInfo>,
    /** Подменённый код выхода pgrep. */
    pgrepExit: undefined as number | undefined,
    /** Журнал подключения Steam в контейнере сессии (`CONNECTION_LOG`). */
    connectionLog: "",
    /** Чтение журнала подключения (`tail`) падает не-`gone` ошибкой (контейнер жив). */
    connectionLogFails: false,
    /** Содержимое `/tmp/cg-game-exit` (нет — файла нет). */
    gameExit: undefined as string | undefined,
    /** Файлы в контейнере сессии для `getArchive` (полный путь → текст). */
    home: {} as Record<string, string>,
    /** Сбой подсчёта маркеров: `exit` — grep вышел с кодом 2, `docker` — exec упал. */
    cloudFail: undefined as "exit" | "docker" | undefined,
    /** Закрыт — `grep` журнала облака ждёт его открытия. */
    cloudGate: undefined as Deferred.Deferred<void> | undefined,
    /**
     * Ответы `cg-session-stage` по очереди: строка — stdout (с переводом строки),
     * `DockerError` — exec упал, `{ exitCode }` — скрипт вышел с этим кодом.
     * Очередь пуста — повторяется последний ответ (сначала `steam`).
     */
    stages: [] as Array<string | DockerError | { exitCode: number }>,
    lastStage: "steam" as string | DockerError | { exitCode: number },
    /** Коды `cg-session-windows` и его список; `undefined` — скрипта нет (старый образ). */
    windows: undefined as
      { focus: number; list: number; stdout: string } | undefined,
    /** Ответ `cg-game-fps`; `undefined` — скрипта нет (старый образ). */
    gameFps: undefined as { exitCode: number; stdout: string } | undefined,
    /** Число вызовов `cg-session-stage` (в `calls` не пишутся: опрос частый). */
    stageChecks: 0,
    /** Закрыт — `docker start` контейнера сессии ждёт его открытия. */
    startGate: undefined as Deferred.Deferred<void> | undefined,
    /** Держит `ProfileStore.get`, пока не открыт. */
    storeGate: undefined as Deferred.Deferred<void> | undefined,
    /** Код выхода команды, открывающей ворота дома. */
    gateExit: 0,
    /** Ответ пробы GPU в контейнере; `undefined` — файла нет. */
    gpuFacts: undefined as string | undefined,
    /** Код выхода помощника по имени (нет — 0). */
    helperExit: {} as Record<string, number>,
    /** Записи лога уровня Warn и выше: `[уровень, сообщение…]`. */
    logged: [] as Array<string>,
    /** Число любых обращений к DockerClient. */
    dockerCalls: 0,
    /** `logLines(follow: false)` отдаёт это (дочитывание хвоста контейнера). */
    containerLogLines: [] as DockerLogLine[],
    /** Тома, которые есть в dockerd (`volumeExists`). */
    volumes: [] as string[],
    /** Созданные overlay-тома (`createVolume`) целиком. */
    createdVolumes: [] as OverlayVolumeSpec[],
    /** Тома с метками для `listVolumes`. */
    labelledVolumes: [] as Array<{
      name: string;
      labels: Record<string, string>;
    }>,
    /** Архивы, положенные в контейнеры (`putArchive`). */
    put: [] as Array<{ container: string; path: string; tar: Uint8Array }>,
    /** Что пакует cg-profile-pack в контейнере сессии и в помощнике импорта. */
    packed: bytes("session-home-tar"),
    legacy: bytes("legacy-home-tar"),
    /** Размер упакованного архива по `archiveSize` (нет — настоящий размер). */
    packedSize: undefined as number | undefined,
    legacySize: undefined as number | undefined,
    packExit: 0,
    /** Вывод `cg-profile-pack --top` (список крупнейших каталогов) для сообщения об ошибке размера. */
    packTop: undefined as string | undefined,
    /** `cg-profile-pack --top` падает (сбой глотается, базовое сообщение не меняется). */
    packTopFail: false,
    /** Объекты профилей в хранилище (расшифрованные tar). */
    profiles: { "profiles/u1/v7.cgp": bytes("profile-v7-tar") } as Record<
      string,
      Uint8Array
    >,
    uploaded: [] as Array<{ userId: string; tar: Uint8Array }>,
    putFail: false,
    commits: [] as ProfileCommit[],
    commit: "accept" as "accept" | "reject" | "fail",
    /**
     * Сколько ближайших `stop`/`remove` контейнеров сессий (`cg-session-*`) и
     * `removeVolume` падают, как при процессе в D-состоянии.
     */
    stopFails: 0,
    removeFails: 0,
    removeVolumeFails: 0,
    /**
     * Замеры ресурсов игры: `docker stats` (счётчики CPU растут на шаг за
     * вызов), `docker top` и вывод `nvidia-smi`; `undefined` у `smi`/
     * `gpuProcesses` — `nvidia-smi` не ответил.
     */
    metrics: {
      memoryBytes: 512 * MiB,
      cpuStep: 0,
      systemStep: 120_000_000_000,
      onlineCpus: 12,
      statsCalls: 0,
      statsFail: false,
      /** Сколько «идёт» каждый `docker stats` (по TestClock): медленный замер. */
      statsDelay: undefined as Duration.Input | undefined,
      topPids: [] as number[],
      topFail: false,
      smi: smiLine(300, 0) as string | undefined,
      gpuProcesses: gpuProcessesXml([]) as string | undefined,
    },
  };
  /** Свободно на ФС scratch (`FreeSpace`) и каталоги, которые проверялись. */
  const disk = {
    freeBytes: 1024 * 1024 * 1024 * 1024,
    /** statfs не удался. */
    fail: false,
    checked: [] as string[],
  };
  const record = (call: string) => {
    state.dockerCalls++;
    state.calls.push(call);
  };
  const docker: DockerClientShape = {
    ...unusedDocker,
    create: (spec) =>
      Effect.suspend(() => {
        record(`create ${spec.name}`);
        if (state.failCreate && spec.name.startsWith("cg-session-"))
          return Effect.fail(
            new DockerError({
              operation: "create",
              status: 404,
              message: "No such image",
            }),
          );
        state.created.push(spec);
        return Effect.succeed(`id-${spec.name}`);
      }),
    start: (name) =>
      Effect.suspend(() => {
        record(`start ${name}`);
        return state.startGate !== undefined && name.startsWith("cg-session-")
          ? Deferred.await(state.startGate)
          : Effect.void;
      }),
    wait: (name) =>
      Effect.sync(() => {
        record(`wait ${name}`);
        return state.helperExit[name] ?? 0;
      }),
    stop: (name, timeoutSec) =>
      Effect.suspend(() => {
        record(`stop ${name} ${timeoutSec}`);
        if (name.startsWith("cg-session-") && state.stopFails > 0) {
          state.stopFails--;
          return Effect.fail(hung("stop"));
        }
        return Effect.void;
      }),
    remove: (name) =>
      Effect.suspend(() => {
        record(`remove ${name}`);
        if (name.startsWith("cg-session-") && state.removeFails > 0) {
          state.removeFails--;
          return Effect.fail(hung("remove"));
        }
        return Effect.void;
      }),
    inspect: (name) =>
      Effect.sync(() => {
        record(`inspect ${name}`);
        return (
          state.inspected[name] ??
          state.existing.find((container) => container.name === name)
        );
      }),
    logs: () =>
      Effect.sync(() => {
        state.dockerCalls++;
        return state.logs;
      }),
    listByLabel: (label) =>
      Effect.sync(() => {
        record(`list ${label}`);
        return label === "cg.helper" ? state.helpers : state.existing;
      }),
    createVolume: (volume) =>
      Effect.sync(() => {
        state.createdVolumes.push(volume);
        record(`createVolume ${volume.name}`);
      }),
    removeVolume: (name) =>
      Effect.suspend(() => {
        record(`removeVolume ${name}`);
        if (state.removeVolumeFails > 0) {
          state.removeVolumeFails--;
          return Effect.fail(hung("removeVolume"));
        }
        return Effect.void;
      }),
    volumeExists: (name) =>
      Effect.sync(() => {
        record(`volumeExists ${name}`);
        return state.volumes.includes(name);
      }),
    listVolumes: (label) =>
      Effect.sync(() => {
        record(`listVolumes ${label}`);
        return state.labelledVolumes;
      }),
    // Хвосты контейнера. Записывается синхронно в момент вызова —
    // так тест видит точный порядок относительно `stop`/`remove`.
    logLines: (name, opts) => {
      record(`logLines ${name} follow=${opts.follow}`);
      return Stream.fromIterable(state.containerLogLines);
    },
    putArchive: (container, path, tar) =>
      Effect.sync(() => {
        record(`putArchive ${container} ${path}`);
        state.put.push({ container, path, tar });
      }),
    getArchive: (container, path) =>
      Effect.suspend(() => {
        record(`getArchive ${container} ${path}`);
        const text = state.home[path];
        if (text !== undefined)
          return Effect.succeed(
            tarOfFile(path.slice(path.lastIndexOf("/") + 1), bytes(text)),
          );
        // Файлы входа Steam (посев) до записи отсутствуют: пустой дом.
        if (path !== PACK_OUTPUT)
          return Effect.fail(
            new DockerError({
              operation: "getArchive",
              status: 404,
              message: "no such file",
            }),
          );
        return Effect.succeed(
          tarOfFile(
            "cg-profile.tar",
            container.endsWith("-import") ? state.legacy : state.packed,
          ),
        );
      }),
    archiveSize: (container, path) =>
      Effect.suspend(() => {
        record(`archiveSize ${container} ${path}`);
        // Обёртка игры в образе сессии (setLaunchOptions).
        if (path === "/usr/local/bin/cg-game-exit") return Effect.succeed(1024);
        if (path === CONNECTION_LOG)
          return Effect.succeed(Buffer.byteLength(state.connectionLog));
        if (path !== PACK_OUTPUT)
          return Effect.fail(
            new DockerError({
              operation: "archiveSize",
              status: 404,
              message: "no such file",
            }),
          );
        return Effect.succeed(
          container.endsWith("-import")
            ? (state.legacySize ?? state.legacy.length)
            : (state.packedSize ?? state.packed.length),
        );
      }),
    stats: () =>
      Effect.suspend(() => {
        const m = state.metrics;
        if (m.statsFail)
          return Effect.fail(
            new DockerError({ operation: "stats", message: "timeout" }),
          );
        m.statsCalls++;
        const delay =
          m.statsDelay === undefined ? Effect.void : Effect.sleep(m.statsDelay);
        return Effect.as(delay, {
          memoryBytes: m.memoryBytes,
          cpuNanos: m.statsCalls * m.cpuStep,
          systemNanos: m.statsCalls * m.systemStep,
          onlineCpus: m.onlineCpus,
        });
      }),
    top: () =>
      state.metrics.topFail
        ? Effect.fail(new DockerError({ operation: "top", message: "timeout" }))
        : Effect.sync(() => state.metrics.topPids),
    exec: (name, cmd) =>
      Effect.suspend(() => {
        state.dockerCalls++;
        state.execCalls.push(cmd);
        if (cmd[0] === "/usr/local/bin/cg-session-stage") state.stageChecks++;
        else if (
          cmd[0] === "pkill" ||
          // Опрос кадров (`cg-session-exec cg-game-fps`) частый, как и этапов: в `calls` не пишется.
          (cmd[0]?.startsWith("/usr/local/bin/cg-") &&
            cmd[1] !== "/usr/local/bin/cg-game-fps")
        )
          state.calls.push(`exec ${name} ${cmd.join(" ")}`);
        if (state.gone)
          return Effect.fail(
            new DockerError({
              operation: "exec",
              status: 409,
              message: "container is not running",
            }),
          );
        switch (cmd[0]) {
          case "curl":
            if (cmd.at(-1) !== "http://localhost:8080/api/status")
              return Effect.succeed({ exitCode: 2, stdout: "" });
            return Effect.succeed({
              exitCode: state.selkies ? 0 : 7,
              stdout: "",
            });
          case "sh":
            if (cmd.join(" ").includes(HOME_GATE_FILE)) {
              // В журнал — только у образа с воротами: у остальных это пустой вызов.
              if (
                state.inspected[name]?.labels[HOME_GATE_LABEL] === "1" ||
                state.existing.some(
                  (container) =>
                    container.name === name &&
                    container.labels[HOME_GATE_LABEL] === "1",
                )
              )
                state.calls.push(`openGate ${name}`);
              return Effect.succeed({ exitCode: state.gateExit, stdout: "" });
            }
            // Проба защищённой сессии (`commands.probeWithKey`): ключ читает
            // сама команда из `$SELKIES_MASTER_TOKEN` окружения контейнера —
            // здесь (как и в проде) его нет литералом в аргументах `cmd`.
            if (cmd.length !== commands.probeWithKey.length)
              return Effect.succeed({ exitCode: 2, stdout: "" });
            if (!cmd.every((arg, i) => arg === commands.probeWithKey[i]))
              return Effect.succeed({ exitCode: 2, stdout: "" });
            return Effect.succeed({
              exitCode: state.selkies ? 0 : 7,
              stdout: "",
            });
          case "pgrep":
            if (
              cmd.join(" ") !==
              (state.ownGame
                ? "pgrep -f cg-game-exit /opt/cg-game/run( |$)"
                : "pgrep -f AppId=1794680( [^I]|$)")
            )
              return Effect.succeed({ exitCode: 2, stdout: "" });
            return Effect.succeed({
              exitCode: state.pgrepExit ?? (state.game ? 0 : 1),
              stdout: state.game ? "42\n" : "",
            });
          case "grep":
            state.cloudChecks++;
            if (
              cmd.join("|") !==
              [
                "grep",
                "-E",
                "\\[AppID 1794680\\] (Starting sync \\(up,AC Exit|Upload complete)",
                CLOUD_LOG,
              ].join("|")
            )
              return Effect.succeed({ exitCode: 2, stdout: "" });
            if (state.cloudFail === "exit")
              return Effect.succeed({ exitCode: 2, stdout: "" });
            if (state.cloudFail === "docker")
              return Effect.fail(
                new DockerError({ operation: "exec", message: "timeout" }),
              );
            return (
              state.cloudGate === undefined
                ? Effect.void
                : Deferred.await(state.cloudGate)
            ).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  const line = (text: string) =>
                    `[2026-12-23 11:25:58] [AppID 1794680] ${text}\n`;
                  const started = line("Starting sync (up,AC Exit,)");
                  const stdout =
                    (started + line(state.cloudResult)).repeat(state.cloud) +
                    (state.cloudUploading ? started : "");
                  return { exitCode: stdout === "" ? 1 : 0, stdout };
                }),
              ),
            );
          case "cat":
            if (cmd[1] === GPU_FACTS_FILE)
              return Effect.succeed(
                state.gpuFacts === undefined
                  ? { exitCode: 1, stdout: "" }
                  : { exitCode: 0, stdout: state.gpuFacts },
              );
            if (cmd.join(" ") !== "cat /tmp/cg-game-exit")
              return Effect.succeed({ exitCode: 2, stdout: "" });
            return Effect.succeed(
              state.gameExit === undefined
                ? { exitCode: 1, stdout: "" }
                : { exitCode: 0, stdout: state.gameExit },
            );
          case "/usr/local/bin/cg-game-close":
            if (state.ownGame || cmd.join(" ") !== `${cmd[0]} 1794680`)
              return Effect.succeed({ exitCode: 2, stdout: "" });
            if (state.closeFails)
              return Effect.succeed({ exitCode: 1, stdout: "" });
            state.game = false;
            return Effect.succeed({ exitCode: 0, stdout: "" });
          case "pkill":
            if (
              !state.ownGame ||
              cmd.join(" ") !== "pkill -TERM -f ^/opt/cg-game/"
            )
              return Effect.succeed({ exitCode: 2, stdout: "" });
            if (state.pkillKills) state.game = false;
            return Effect.succeed({ exitCode: 0, stdout: "" });
          case "/usr/local/bin/cg-session-stage": {
            if (
              cmd.join(" ") !==
              `/usr/local/bin/cg-session-stage ${state.ownGame ? "--own" : "1794680"}`
            )
              return Effect.succeed({ exitCode: 2, stdout: "" });
            const answer = state.stages.shift() ?? state.lastStage;
            state.lastStage = answer;
            if (answer instanceof DockerError) return Effect.fail(answer);
            return Effect.succeed(
              typeof answer === "string"
                ? { exitCode: 0, stdout: `${answer}\n` }
                : { exitCode: answer.exitCode, stdout: "" },
            );
          }
          case "/usr/local/bin/cg-session-exec":
            return Effect.succeed(
              state.gameFps ?? { exitCode: 127, stdout: "" },
            );
          case "/usr/local/bin/cg-session-windows": {
            const { windows } = state;
            if (windows === undefined)
              return Effect.succeed({ exitCode: 127, stdout: "" });
            return Effect.succeed(
              cmd[1] === "focus"
                ? { exitCode: windows.focus, stdout: "" }
                : { exitCode: windows.list, stdout: windows.stdout },
            );
          }
          case "tail": {
            const match = /^\+(\d+)$/.exec(cmd[2] ?? "");
            if (match === null || cmd[3] !== CONNECTION_LOG)
              return Effect.succeed({ exitCode: 2, stdout: "" });
            if (state.connectionLogFails)
              return Effect.fail(
                new DockerError({ operation: "exec", message: "timeout" }),
              );
            return Effect.succeed({
              exitCode: 0,
              stdout: state.connectionLog.slice(Number(match[1]) - 1),
            });
          }
          case "/usr/local/bin/cg-steam-shutdown":
            return Effect.succeed({ exitCode: 0, stdout: "" });
          case "/usr/local/bin/cg-profile-pack":
            if (cmd[1] === "--top") {
              if (state.packTopFail)
                return Effect.fail(
                  new DockerError({ operation: "exec", message: "top failed" }),
                );
              return Effect.succeed({
                exitCode: 0,
                stdout: state.packTop ?? "",
              });
            }
            return Effect.succeed({ exitCode: state.packExit, stdout: "" });
          default:
            return Effect.succeed({ exitCode: 127, stdout: "" });
        }
      }),
  };
  const store = ProfileStore.of({
    get: (objectKey) =>
      Effect.suspend(() => {
        state.calls.push(`store.get ${objectKey}`);
        const tar = state.profiles[objectKey];
        const answer =
          tar === undefined
            ? Effect.fail(
                new ProfileStoreError({
                  operation: "get",
                  message: "NoSuchKey",
                }),
              )
            : Effect.succeed(tar);
        return state.storeGate === undefined
          ? answer
          : Deferred.await(state.storeGate).pipe(Effect.andThen(answer));
      }),
    put: (userId, tar) =>
      Effect.suspend(() => {
        state.calls.push(`store.put ${userId}`);
        if (state.putFail)
          return Effect.fail(
            new ProfileStoreError({
              operation: "put",
              message: "connection refused",
            }),
          );
        state.uploaded.push({ userId, tar });
        return Effect.succeed({
          objectKey: `profiles/${userId}/new.cgp`,
          sizeBytes: tar.length + 32,
        });
      }),
    remove: (objectKey) =>
      Effect.sync(() => void state.calls.push(`store.remove ${objectKey}`)),
    forget: (userId) =>
      Effect.sync(() => void state.calls.push(`store.forget ${userId}`)),
  });
  const committer = ProfileCommitter.of({
    commit: (payload) =>
      Effect.suspend(() => {
        state.calls.push(`commit ${payload.objectKey}`);
        state.commits.push(payload);
        if (state.commit === "fail")
          return Effect.fail(
            new ProfileCommitError({ message: "orchestrator unreachable" }),
          );
        return Effect.succeed(state.commit === "accept");
      }),
    attach: () => Effect.void,
  });
  return { state, docker, store, committer, disk };
};

export type Fake = ReturnType<typeof makeFake>;

export interface Harness {
  readonly fake: Fake;
  readonly supervisor: SessionSupervisorShape;
  /**
   * Отчёты, накопившиеся к этому моменту, кроме `SessionStage` и
   * `SessionMetrics` (их проверяют свои тесты через `drainAll`).
   */
  readonly drain: Effect.Effect<Array<AgentReport>>;
  /** Все отчёты, накопившиеся к этому моменту. */
  readonly drainAll: Effect.Effect<Array<AgentReport>>;
  readonly tick: (duration: Duration.Input) => Effect.Effect<void>;
}

/**
 * Супервизор на фейках и TestClock; `setup` готовит фейк до старта.
 * `templates` — фейк `PrefixTemplates`: `ensure` пишет `templates.ensure
 * <appId>` в журнал вызовов (нет — сервис по умолчанию, без записи).
 * `config` перекрывает поля конфига агента.
 */
export const run = (
  body: (h: Harness) => Effect.Effect<void, unknown>,
  setup: (fake: Fake) => void = () => {},
  options: {
    readonly templates?: boolean;
    readonly config?: Partial<AgentConfigValues>;
    /** `LogSink`: нет — хвосты Steam/контейнера ничего не делают (как в проде без центральных логов). */
    readonly logSink?: LogSinkShape;
    /**
     * Минимальный уровень лога, попадающего в `fake.state.logged`. По
     * умолчанию `"Warn"`; тестам `Effect.logInfo` (этапы, «Session stopped»)
     * нужен `"All"`.
     */
    readonly minLogLevel?: "Warn" | "All";
    /**
     * Адрес Selkies для `postTokens`. По умолчанию —
     * `TunnelUpstream`-умолчание (`http://cg-session-<id>:8080`, недостижим
     * из теста); тесты защищённого стрима подставляют фейковый `Bun.serve`.
     */
    readonly tunnelUpstream?: (sessionId: string) => string;
    /** Нет — настоящие асинхронные вызовы `ShareCommand`. */
    readonly share?: ShareCommandShape;
  } = {},
) => {
  const fake = makeFake();
  setup(fake);
  const program = Effect.gen(function* () {
    const context = yield* Layer.build(
      SessionSupervisor.layer.pipe(
        Layer.provide(Layer.succeed(DockerClient, fake.docker)),
        Layer.provide(Layer.succeed(ProfileStore, fake.store)),
        Layer.provide(Layer.succeed(ProfileCommitter, fake.committer)),
        Layer.provide(
          Layer.succeed(
            AgentConfig,
            testConfig({ scratchDir: fake.state.scratch, ...options.config }),
          ),
        ),
      ),
    );
    const supervisor = Context.get(context, SessionSupervisor);
    const drainAll = Queue.clear(supervisor.reports);
    const drain = drainAll.pipe(
      Effect.map((reports) =>
        reports.filter(
          (report) =>
            report._tag !== "SessionStage" && report._tag !== "SessionMetrics",
        ),
      ),
    );
    const tick = (duration: Duration.Input) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(duration);
        // 300, не 20: форкнутые fiber хвостов (`startTails`) соперничают за ход
        // планировщика с fiber на `Effect.sleep`/`Clock` — при малом бюджете `yieldNow`
        // опрос/детекция сбоя иногда не доходит до ассерта (воспроизводится и на уже
        // существующем тесте, если включить ему `LogSink`).
        for (let i = 0; i < 300; i++) yield* Effect.yieldNow;
      });
    yield* tick("0 seconds");
    yield* body({ fake, supervisor, drain, drainAll, tick });
  });
  return Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(HostProbe, {
        ...defaultHostProbe,
        nvidiaSmi: Effect.sync(() => fake.state.metrics.smi),
        nvidiaSmiProcesses: Effect.sync(() => fake.state.metrics.gpuProcesses),
      }),
      Effect.provideService(FreeSpace, (dir) =>
        Effect.suspend(() => {
          fake.disk.checked.push(dir);
          return fake.disk.fail
            ? Effect.fail(new DiskSpaceError({ dir, message: "EIO" }))
            : Effect.succeed(fake.disk.freeBytes);
        }),
      ),
      (effect) =>
        options.templates === true
          ? Effect.provideService(effect, PrefixTemplates, {
              ensure: (appId) =>
                Effect.sync(() => {
                  fake.state.calls.push(`templates.ensure ${appId}`);
                  return "built" as const;
                }),
              building: () => false,
            })
          : effect,
      Effect.provide(
        Logger.layer([
          Logger.make(({ logLevel, message }) => {
            fake.state.logged.push(JSON.stringify([logLevel, message]));
          }),
        ]),
      ),
      Effect.provideService(
        References.MinimumLogLevel,
        options.minLogLevel ?? "Warn",
      ),
      (effect) =>
        options.logSink === undefined
          ? effect
          : Effect.provideService(effect, LogSink, options.logSink),
      (effect) =>
        options.share === undefined
          ? effect
          : Effect.provideService(effect, ShareCommand, options.share),
      (effect) =>
        options.tunnelUpstream === undefined
          ? effect
          : Effect.provideService(
              effect,
              TunnelUpstream,
              options.tunnelUpstream,
            ),
      Effect.ensuring(
        Effect.sync(() =>
          rmSync(fake.state.scratch, { recursive: true, force: true }),
        ),
      ),
    ),
  );
};

/** Созданные контейнеры сессий (без помощников). */
export const sessionSpecs = (fake: Fake) =>
  fake.state.created.filter((spec) => spec.labels["cg.helper"] === undefined);

/** Вызовы после первого `from` (включительно). */
export const callsFrom = (fake: Fake, from: string) =>
  fake.state.calls.slice(fake.state.calls.indexOf(from));

/** Остановка контейнера сессии `id` с сохранённым профилем: удалить его и слои. */
export const removedWithLayers = (id: string) => [
  `stop cg-session-${id} 15`,
  `remove cg-session-${id}`,
  `removeVolume cg-s-${id}-client`,
  `removeVolume cg-s-${id}-apps`,
  `remove cg-s-${id}-cleanup`,
  `create cg-s-${id}-cleanup`,
  `start cg-s-${id}-cleanup`,
  `wait cg-s-${id}-cleanup`,
  `remove cg-s-${id}-cleanup`,
];

/** Помощник, который держит тома слоёв `id` смонтированными до старта контейнера. */
export const held = (id: string) => [
  `remove cg-s-${id}-hold`,
  `create cg-s-${id}-hold`,
  `start cg-s-${id}-hold`,
];

/** Помощник, снимающий метку volatile со слоёв оставленного контейнера `id`. */
export const unmarked = (id: string) => [
  `remove cg-s-${id}-unmark`,
  `create cg-s-${id}-unmark`,
  `start cg-s-${id}-unmark`,
  `wait cg-s-${id}-unmark`,
  `remove cg-s-${id}-unmark`,
];

export const start: Extract<AgentCommand, { _tag: "StartSession" }> = {
  _tag: "StartSession",
  sessionId: "s1",
  userId: "u1",
  appId: 1794680,
  slot: 1,
  udpPort: 59001,
  profile: null,
  steamLogin: null,
};

export const streamUrl = "http://cg-session-s1:8080";

/** Токен владельца, с которым оркестратор шлёт защищённый `StartSession`. */
export const OWNER_TOKEN = "owner-raw-token";

/** `StartSession` с токеном владельца — агент включает защищённый режим. */
export const protectedStart: typeof start = {
  ...start,
  streamToken: Redacted.make(OWNER_TOKEN),
};

/**
 * Ждёт, пока `predicate` станет истинным: до 50 тиков, потом до 5 с с паузами.
 * Нужен там, где `finish` хвостов читает настоящие файлы через
 * `node:fs/promises`: это реальный ввод-вывод, а не сон на `TestClock`, и
 * конечное число `yieldNow` внутри одного `tick` не гарантирует, что чтение
 * успеет завершиться — особенно под нагрузкой (весь набор тестов агента
 * параллельно). Условие обычно истинно уже после первого-второго тика,
 * остальное — подстраховка.
 */
export const until = (h: Harness, predicate: () => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 50 && !predicate(); i++) yield* h.tick("0 seconds");
    const deadline = performance.now() + 5_000;
    while (!predicate() && performance.now() < deadline) {
      yield* Effect.promise(() => Bun.sleep(5));
      yield* h.tick("0 seconds");
    }
  });

/**
 * Старт сессии и ожидание StreamReady (Selkies уже отвечает). Ждёт так же, как
 * `until`: с `LogSink` хвосты читают настоящие файлы, и под нагрузкой CI одного
 * тика не хватает, чтобы StreamReady успел дойти.
 */
export const startReady = (h: Harness) =>
  Effect.gen(function* () {
    yield* h.supervisor.handle(start);
    const reports: Array<unknown> = [];
    const ready = () =>
      reports.some(
        (report) => (report as { _tag: string })._tag === "StreamReady",
      );
    const deadline = performance.now() + 5_000;
    for (let i = 0; !ready() && (i < 50 || performance.now() < deadline); i++) {
      if (i >= 50) yield* Effect.promise(() => Bun.sleep(5));
      yield* h.tick("0 seconds");
      reports.push(...(yield* h.drain));
    }
    expect(reports).toEqual([
      {
        _tag: "StreamReady",
        sessionId: "s1",
        streamUrl,
        protected: false,
        sharedKeyboard: false,
      },
    ]);
  });

/** Этапы `SessionStage` из отчётов (остальные отбрасываются). */
export const stagesOf = (reports: ReadonlyArray<AgentReport>) =>
  reports.flatMap((report) =>
    report._tag === "SessionStage" ? [[report.sessionId, report.stage]] : [],
  );

export const loginUsers =
  "/home/ubuntu/.local/share/Steam/config/loginusers.vdf";
