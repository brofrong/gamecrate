// SessionSupervisor: контейнеры сессий на воркере. По команде оркестратора
// готовит overlay-слои, создаёт контейнер, кладёт в него профиль пользователя и
// запускает, ждёт Selkies, следит за процессом игры; при остановке ждёт выгрузку
// облака Steam, сохраняет профиль и убирает контейнер со слоями (профиль не
// сохранён — контейнер со слоями остаётся). Зависшую остановку (процесс в
// D-состоянии) повторяет в фоне, пока контейнер не уберётся (после
// `CLEANUP_GIVE_UP` — реже и с `session-container-stuck`), итог сессии сообщает
// сразу (`cleanupPending`). Отчёты складывает в очередь `reports` (их по порядку
// отправляет OrchestratorLink). Пока игра идёт, снимает замеры её ресурсов
// (`SessionMetrics`, спека 2026-10-29 §4.1).
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentReport,
  type EgsLaunch,
  type GameEnd,
  type GameEndReason,
  type ProfileRef,
  type RunningSession,
  SessionStage,
  type SteamLoginSeed,
} from "@cg/rpc";
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Redacted,
  Ref,
  Result,
  Scope,
  Semaphore,
} from "effect";
import { AgentConfig } from "./config";
import {
  type ContainerInfo,
  type ContainerSpec,
  type ContainerStats,
  DockerClient,
  type DockerError,
  isGone,
} from "./DockerClient";
import { egsGameDir, putExchangeCode } from "./egs/EgsGames";
import { parseGpuProcesses, parseNvidiaSmi } from "./hostProbe";
import { HELPER_LABEL } from "./Helper";
import { isValidId } from "./ids";
import { LogSink } from "./logs/LogSink";
import { startTails, STEAM_LOG_FILES } from "./logs/tails";
import {
  initialDialogState,
  nextDialog,
  parseStageOutput,
} from "./stageOutput";
import { OWN_GAME_LABEL } from "./OwnGames";
import {
  cleanup,
  holdVolumes,
  type Overlays,
  prepare,
  sessionLayers,
  unmarkVolatile,
} from "./Overlay";
import { FreeSpace, hasFreeSpace } from "./DiskSpace";
import { PrefixTemplates } from "./PrefixTemplate";
import { restoreProfile, saveProfile } from "./profile/HomeProfile";
import type { ProfileCommitter } from "./profile/ProfileCommitter";
import type { ProfileStore } from "./profile/ProfileStore";
import {
  EMPTY_SAMPLE,
  METRICS_REPORT,
  METRICS_SAMPLE,
  MetricsAccumulator,
  type MetricsSample,
  sessionVram,
} from "./SessionMetrics";
import {
  awaitSteamLogon,
  CONNECTION_LOG,
  connectionLogTail,
} from "./steam/connectionLog";
import {
  clearLaunchOptions,
  clearSteamLogin,
  disableShaderPreCaching,
  seedSteamLogin,
  setLaunchOptions,
} from "./steam/seedContainer";
import {
  postTokens,
  selkiesTokenTable,
  SHARED_KEYBOARD_LABEL,
  streamMasterToken,
} from "./StreamAccess";
import { TunnelUpstream } from "./TunnelClient";
import { HostProbe } from "./WorkerMonitor";
import { commands, gameCommands, isEgs, isOwn } from "./supervisor/commands";
import {
  ACCESS_REPOST_INTERVAL,
  BASE_VERSION_LABEL,
  CLEANUP_GIVE_UP,
  CLEANUP_RETRY,
  CLEANUP_STUCK_RETRY,
  CLOUD_POLL,
  CLOUD_TIMEOUT,
  EGS_GAME_LABEL,
  failReasons,
  GAME_EXIT_POLL,
  GAME_EXIT_TIMEOUT,
  GAME_POLL,
  GPU_FAILURE_LINE,
  HEARTBEAT_INTERVAL,
  LOGIN_LOG_POLL,
  LOGIN_LOG_TIMEOUT,
  READY_POLL,
  READY_TIMEOUT,
  SEEDED_LOGIN_TIMEOUT,
  STAGE_CHECK_TIMEOUT,
  STAGE_POLL,
  STAGE_SLOW_AFTER,
  STAGE_SLOW_POLL,
  STOP_TIMEOUT_SEC,
  streamAccessApplyFailedReason,
  streamAccessUnknownReason,
  USER_LABEL,
} from "./supervisor/constants";
import {
  envValue,
  formatOwnGame,
  parseBaseVersion,
  parseOwnGame,
} from "./supervisor/labels";
import {
  isScriptStage,
  parseEgsExitReason,
  parseGameExit,
  stageRank,
} from "./supervisor/parsers";
import {
  Abort,
  CheckFailed,
  type CleanupMode,
  type CloudCount,
  type GameMetrics,
  type Outcome,
  type Session,
  type SessionCommand,
  type StartSession,
  type Target,
} from "./supervisor/session";
import {
  containerName,
  isDirectory,
  ownGameSource,
  profileSavedMarker,
  sessionPassword,
  sessionSpec,
  streamUrlFor,
} from "./supervisor/specs";

export { commands, gameCommands } from "./supervisor/commands";
export {
  ACCESS_REPOST_INTERVAL,
  BASE_VERSION_LABEL,
  CLEANUP_GIVE_UP,
  CLEANUP_RETRY,
  CLEANUP_STUCK_RETRY,
  CLOUD_LOG,
  CLOUD_MARKER,
  CLOUD_POLL,
  CLOUD_TIMEOUT,
  EGS_GAME_LABEL,
  failReasons,
  GAME_EXIT_FILE,
  GAME_EXIT_POLL,
  GAME_EXIT_TIMEOUT,
  GAME_POLL,
  GPU_FAILURE_LINE,
  HEARTBEAT_INTERVAL,
  LOGIN_LOG_POLL,
  LOGIN_LOG_TIMEOUT,
  PROFILE_SAVED_MARKER,
  READY_POLL,
  READY_TIMEOUT,
  SEEDED_LOGIN_TIMEOUT,
  SELKIES_PORT,
  SHM_SIZE_BYTES,
  STAGE_CHECK_TIMEOUT,
  STAGE_POLL,
  STAGE_SLOW_AFTER,
  STAGE_SLOW_POLL,
  STOP_TIMEOUT_SEC,
  USER_LABEL,
} from "./supervisor/constants";
export { parseEgsExitReason, parseGameExit } from "./supervisor/parsers";
export type { SessionCommand } from "./supervisor/session";
export {
  containerName,
  desktopSpec,
  profileSavedMarker,
  sessionPassword,
  sessionSpec,
  streamUrlFor,
} from "./supervisor/specs";

/** Допустимый `sessionId`/`userId` (см. `ids.ts`). */
export { isValidId };

export interface SessionSupervisorShape {
  /** Команда оркестратора; возвращается сразу, работа идёт в фоне. */
  readonly handle: (command: SessionCommand) => Effect.Effect<void>;
  /** Живые сессии для `agent.connect.running` (с момента приёма StartSession). */
  readonly snapshot: Effect.Effect<ReadonlyArray<RunningSession>>;
  /** Отчёты оркестратору в порядке возникновения. */
  readonly reports: Queue.Queue<AgentReport>;
  /**
   * Сессия идёт на этом агенте и её стрим готов (после `StreamReady`, до
   * начала остановки): только к такой открывается тоннель стрима
   * (`TunnelClient`, спека 2026-11-09 §4).
   */
  readonly hasStream: (sessionId: string) => boolean;
}

const make = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const docker = yield* DockerClient;
  const probe = yield* HostProbe;
  const freeSpace = yield* FreeSpace;
  const templates = yield* PrefixTemplates;
  const scope = yield* Effect.scope;
  /** Адрес Selkies сессии для `postTokens` (задача 4); тесты подставляют фейк. */
  const upstreamFor = yield* TunnelUpstream;
  const services = yield* Effect.context<
    AgentConfig | DockerClient | ProfileStore | ProfileCommitter
  >();
  /** Профиль и слои — функции на сервисах агента (их же использует установщик). */
  const withServices = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      AgentConfig | DockerClient | ProfileStore | ProfileCommitter
    >,
  ) => Effect.provideContext(effect, services);
  const sessions = new Map<string, Session>();
  const reports = yield* Queue.unbounded<AgentReport>();
  const emit = (report: AgentReport) =>
    Queue.offer(reports, report).pipe(Effect.asVoid);

  const exec = (target: Target, cmd: ReadonlyArray<string>) =>
    docker.exec(target.name, cmd);

  /** Exec, для которого «контейнера нет» — конец сессии. */
  const execAlive = (target: Target, cmd: ReadonlyArray<string>) =>
    exec(target, cmd).pipe(
      Effect.catchIf(isGone, (cause) =>
        Effect.fail(new Abort({ reason: failReasons.containerGone, cause })),
      ),
    );

  /** grep -c: 0 — есть совпадения, 1 — нет (stdout «0»); другое — ошибка (нет файла и т.п.). */
  const cloudCount = (target: Target): Effect.Effect<CloudCount> =>
    exec(target, commands.cloud).pipe(
      Effect.map(({ exitCode, stdout }): CloudCount => {
        const count = Number(stdout.trim());
        return (exitCode === 0 || exitCode === 1) &&
          stdout.trim() !== "" &&
          Number.isInteger(count) &&
          count >= 0
          ? count
          : "unknown";
      }),
      Effect.orElseSucceed((): CloudCount => "unknown"),
    );

  /** pgrep: 0 — игра идёт, 1 — нет; любой другой код — проверка не удалась. */
  const gameAlive = (target: Target) =>
    execAlive(target, gameCommands(target).game).pipe(
      Effect.flatMap(({ exitCode }) =>
        exitCode === 0
          ? Effect.succeed(true)
          : exitCode === 1
            ? Effect.succeed(false)
            : Effect.fail(
                new CheckFailed({ message: `pgrep exited with ${exitCode}` }),
              ),
      ),
    );

  /**
   * Своя игра после SIGTERM, EGS-игра после `cg-egs-close` (`wineserver -k`):
   * ждёт, пока обёртка `cg-game-exit` уйдёт (игра вышла и конец записан), не
   * дольше `GAME_EXIT_TIMEOUT` — иначе предупреждение. Контейнера нет — ждать
   * нечего; сбой проверки — опрос продолжается.
   */
  const awaitGameExit = (session: Session) =>
    Effect.gen(function* () {
      while (
        yield* gameAlive(session).pipe(
          Effect.catchTag("Abort", () => Effect.succeed(false)),
          Effect.catchTag(["DockerError", "CheckFailed"], () =>
            Effect.succeed(true),
          ),
        )
      )
        yield* Effect.sleep(GAME_EXIT_POLL);
    }).pipe(
      Effect.timeoutOrElse({
        duration: GAME_EXIT_TIMEOUT,
        orElse: () =>
          Effect.logWarning(
            "Game did not exit after SIGTERM, saving the profile anyway",
            { sessionId: session.sessionId },
          ),
      }),
    );

  /** Ждёт ответа Selkies; строка про GPU в логе или таймаут — `Abort`. */
  const waitReady = (session: Session) =>
    Effect.gen(function* () {
      // Защищённая сессия: проба шлёт главный ключ (`$SELKIES_MASTER_TOKEN`
      // из окружения контейнера, не литерал аргумента `docker exec`) — иначе
      // Selkies в secure mode ответит на /api/status отказом.
      const probeCommand =
        session.masterToken !== undefined
          ? commands.probeWithKey
          : commands.probe;
      while (true) {
        const ready = yield* execAlive(session, probeCommand).pipe(
          Effect.map(({ exitCode }) => exitCode === 0),
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Selkies probe failed", {
              sessionId: session.sessionId,
              error: error.message,
            }).pipe(Effect.as(false)),
          ),
        );
        // Строка entrypoint'а печатается до старта Selkies — к моменту ответа
        // она уже в логе.
        const logs = yield* docker
          .logs(session.name)
          .pipe(Effect.orElseSucceed(() => ""));
        if (logs.includes(GPU_FAILURE_LINE))
          return yield* new Abort({ reason: failReasons.gpuCapture });
        if (ready) return;
        yield* Effect.sleep(READY_POLL);
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: READY_TIMEOUT,
        orElse: () =>
          Effect.fail(new Abort({ reason: failReasons.streamTimeout })),
      }),
    );

  /**
   * Защищённая сессия (`session.access` — свежий запуск с токеном владельца,
   * задача 4): отдать Selkies таблицу «только владелец» главным ключом,
   * повторяя каждые `READY_POLL`, пока она не ответит 2xx. Без `access` —
   * нечего слать (ни свежего не защищённого запуска, ни усыновлённой сессии:
   * там таблица Selkies уже есть и не наша — POST не шлём).
   *
   * Каждая попытка — под замком сессии (`accessLock`, ревью задачи 5,
   * Important #1) и читает `session.access` заново внутри него, а не одну
   * таблицу, захваченную перед циклом: иначе успевшая внутри повторов
   * `SetStreamAccess` отдаёт Selkies гостей, а следующая попытка этой
   * функции затирает их назад устаревшей таблицей «только владелец».
   */
  const postOwnerTable = (session: Session) =>
    Effect.gen(function* () {
      if (session.access === undefined || session.masterToken === undefined)
        return;
      const masterToken = session.masterToken;
      const base = upstreamFor(session.sessionId);
      while (
        yield* Effect.gen(function* () {
          const table = selkiesTokenTable(session.access?.tokens ?? []);
          return yield* postTokens(base, masterToken, table).pipe(
            Effect.as(false),
            Effect.catchTag("StreamAccessError", (error) =>
              Effect.logWarning(
                "Posting the owner token table to Selkies failed, retrying",
                { sessionId: session.sessionId, status: error.status },
              ).pipe(Effect.as(true)),
            ),
          );
        }).pipe(session.accessLock.withPermit)
      )
        yield* Effect.sleep(READY_POLL);
    }).pipe(
      Effect.timeoutOrElse({
        duration: READY_TIMEOUT,
        orElse: () =>
          Effect.fail(new Abort({ reason: failReasons.streamAccess })),
      }),
    );

  /**
   * Применить `SetStreamAccess` под замком сессии (`accessLock`, ревью
   * задачи 5, Important #1/#2): версия устарела — ещё раз проверяем прямо
   * внутри замка (а не только до него, в {@link setStreamAccess}) —
   * пока эта команда ждала захвата замка, его мог опередить и уже применить
   * более новый `SetStreamAccess` или подоспевший повтор; тогда тихо
   * пропускаем (`false`), не трогая уже применённое состояние и не слав
   * Selkies устаревшую таблицу. Иначе — маскируем токены гостей (`addSecret`
   * на все из свежей таблицы — дедуплицирует сам `LogSink`, `removeSecret` на
   * выбывшие из прежней), фиксируем `session.access` и отдаём таблицу Selkies
   * главным ключом; возвращаем `true` — вызывающий отчитается `Applied`.
   */
  const applyStreamAccess = (
    session: Session,
    command: Extract<SessionCommand, { _tag: "SetStreamAccess" }>,
    masterToken: string,
  ) =>
    Effect.gen(function* () {
      if (
        session.access !== undefined &&
        command.version < session.access.version
      )
        return false;
      const previousTokens = session.access?.tokens ?? [];
      const nextValues = new Set(
        command.tokens.map((entry) => Redacted.value(entry.token)),
      );
      const sink = yield* Effect.serviceOption(LogSink);
      if (Option.isSome(sink)) {
        for (const entry of command.tokens)
          sink.value.addSecret(Redacted.value(entry.token));
        for (const entry of previousTokens)
          if (!nextValues.has(Redacted.value(entry.token)))
            sink.value.removeSecret(Redacted.value(entry.token));
      }
      session.access = { version: command.version, tokens: command.tokens };
      const base = upstreamFor(session.sessionId);
      const table = selkiesTokenTable(command.tokens);
      yield* postTokens(base, masterToken, table);
      return true;
    }).pipe(session.accessLock.withPermit);

  /**
   * `SetStreamAccess` (задача 5): обновить таблицу токенов защищённой сессии
   * у Selkies. Неизвестная агенту сессия или сессия без защищённого стрима
   * (`masterToken` не заведён) — POST нечем и кому слать, сразу
   * `StreamAccessFailed`. Версия старше уже применённой — старая команда из
   * гонки двух команд оркестратора в полёте: молча игнорируем (без отчёта,
   * без POST) — это только недорогая отсечка до захвата замка, авторитетная
   * проверка той же версии — внутри {@link applyStreamAccess}.
   *
   * Применение (маскировка токенов, POST) форкается в `session.scope`
   * (ревью задачи 5, Important #2) — иначе `postTokens` (до
   * `POST_TOKENS_TIMEOUT` = 5 с) держит на себе весь поток команд агента
   * (`OrchestratorLink` разбирает команды по очереди один за другим), и
   * зависшая или ещё не поднявшаяся Selkies одной сессии откладывает
   * `OpenTunnel`/`StopSession` всех остальных. `handle` возвращается сразу
   * после форка, не ждя ответа Selkies; `Applied`/`Failed` отчитывается уже
   * из форкнутого fiber.
   */
  const setStreamAccess = (
    command: Extract<SessionCommand, { _tag: "SetStreamAccess" }>,
  ) =>
    Effect.gen(function* () {
      const session = sessions.get(command.sessionId);
      if (session === undefined || session.masterToken === undefined) {
        yield* emit({
          _tag: "StreamAccessFailed",
          sessionId: command.sessionId,
          version: command.version,
          reason: streamAccessUnknownReason,
        });
        return;
      }
      if (
        session.access !== undefined &&
        command.version < session.access.version
      )
        return;
      const masterToken = session.masterToken;
      yield* Effect.forkIn(
        applyStreamAccess(session, command, masterToken).pipe(
          Effect.andThen((applied) =>
            applied
              ? emit({
                  _tag: "StreamAccessApplied",
                  sessionId: command.sessionId,
                  version: command.version,
                })
              : Effect.void,
          ),
          Effect.catchTag("StreamAccessError", (error) =>
            Effect.logWarning(
              "Applying the stream access table to Selkies failed",
              {
                sessionId: command.sessionId,
                version: command.version,
                status: error.status,
              },
            ).pipe(
              Effect.andThen(
                emit({
                  _tag: "StreamAccessFailed",
                  sessionId: command.sessionId,
                  version: command.version,
                  reason: streamAccessApplyFailedReason,
                }),
              ),
            ),
          ),
        ),
        session.scope,
      );
    });

  /**
   * Фоновый повтор последней известной таблицы токенов (задача 5): fiber
   * форкается в `session.scope` после `StreamReady` защищённой сессии
   * (`lifecycle`) — умирает вместе с сессией. Нет известной таблицы (сессия
   * подхвачена после перезапуска агента, `adoptRunning`, и `SetStreamAccess`
   * ещё не пришла) — просто ждём следующего тика, POST не шлём: агент не
   * знает, какую таблицу Selkies уже выдал.
   *
   * Проверка `session.access` и сам POST — под замком сессии (`accessLock`,
   * ревью задачи 5, Important #1), чтобы не разъехаться по времени с
   * `setStreamAccess`/`postOwnerTable`: таблица для POST читается заново
   * прямо внутри замка, а не захватывается раньше него.
   */
  const repostAccess = (session: Session) =>
    Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(ACCESS_REPOST_INTERVAL);
        yield* Effect.gen(function* () {
          if (session.access === undefined || session.masterToken === undefined)
            return;
          const masterToken = session.masterToken;
          const base = upstreamFor(session.sessionId);
          const table = selkiesTokenTable(session.access.tokens);
          yield* postTokens(base, masterToken, table).pipe(
            Effect.catchTag("StreamAccessError", (error) =>
              Effect.logWarning(
                "Reposting the stream access table to Selkies failed",
                { sessionId: session.sessionId, status: error.status },
              ),
            ),
          );
        }).pipe(session.accessLock.withPermit);
      }
    });

  /** Занятая память и загрузка первой GPU по `nvidia-smi`; не ответил — `null`. */
  const gpuNow = probe.nvidiaSmi.pipe(
    Effect.map((csv) => {
      const gpu = csv === undefined ? undefined : parseNvidiaSmi(csv)[0];
      return {
        usedBytes: gpu?.memoryUsedBytes ?? null,
        util: gpu?.utilPercent ?? null,
      };
    }),
  );

  /** Снимок `docker stats`; сбой — `undefined` и причина в `failed`. */
  const statsOf = (session: Session, failed: Array<string>) =>
    docker.stats(session.name).pipe(
      Effect.map((stats): ContainerStats | undefined => stats),
      Effect.catchTag("DockerError", (error) =>
        Effect.sync(() => {
          failed.push(`stats: ${error.message}`);
          return undefined;
        }),
      ),
    );

  /**
   * Один замер контейнера сессии. Сбой любого источника — `null` в его полях;
   * сессию это не трогает. Предупреждение — только когда набор сбойных
   * источников сменился (`state.failing`): иначе постоянный сбой (например,
   * `nvidia-smi -d PIDS` на драйвере 595) давал строку каждые 10 с. CPU в
   * ядрах — разность с прошлым снимком `state.prev`
   * (`Δcpu / Δsystem × ядер`).
   */
  const takeSample = (
    session: Session,
    baselineBytes: number | null,
    state: { prev: ContainerStats | undefined; failing: string },
  ) =>
    Effect.gen(function* () {
      const failed: Array<string> = [];
      const stats = yield* statsOf(session, failed);
      const pids = yield* docker.top(session.name).pipe(
        Effect.map((pids): ReadonlyArray<number> | undefined => pids),
        Effect.catchTag("DockerError", (error) =>
          Effect.sync(() => {
            failed.push(`top: ${error.message}`);
            return undefined;
          }),
        ),
      );
      const xml = yield* probe.nvidiaSmiProcesses;
      if (xml === undefined) failed.push("nvidia-smi processes");
      const gpu = yield* gpuNow;
      if (gpu.usedBytes === null && gpu.util === null)
        failed.push("nvidia-smi");
      let cpuCores: number | null = null;
      if (stats !== undefined && state.prev !== undefined) {
        const system = stats.systemNanos - state.prev.systemNanos;
        const used = stats.cpuNanos - state.prev.cpuNanos;
        if (system > 0 && used >= 0)
          cpuCores = (used / system) * stats.onlineCpus;
      }
      if (stats !== undefined) state.prev = stats;
      const vram = sessionVram({
        processes: xml === undefined ? undefined : parseGpuProcesses(xml),
        pids,
        gpuUsedBytes: gpu.usedBytes,
        baselineBytes,
      });
      // Ключ — имена источников без текста ошибки (он может меняться).
      const failing = failed.map((reason) => reason.split(":")[0]).join("|");
      const changed = failing !== state.failing;
      state.failing = failing;
      if (failed.length > 0 && changed)
        yield* Effect.logWarning("Session metrics sample failed", {
          sessionId: session.sessionId,
          failed,
        });
      return {
        vramBytes: vram.bytes,
        vramSource: vram.source,
        ramBytes: stats?.memoryBytes ?? null,
        cpuCores,
        gpuUtil: gpu.util,
      } satisfies MetricsSample;
    });

  const emitMetrics = (session: Session, metrics: GameMetrics) =>
    emit({
      _tag: "SessionMetrics",
      sessionId: session.sessionId,
      ...metrics.acc.snapshot(),
    });

  /**
   * Итоговый `SessionMetrics` (игра закрылась или остановка): хвост игры после
   * последнего замера идёт во время, замеры сессии на этом кончаются.
   */
  const finalMetrics = (session: Session) =>
    Effect.gen(function* () {
      const metrics = session.metrics;
      if (metrics === undefined) return;
      session.metrics = undefined;
      const now = yield* Clock.currentTimeMillis;
      metrics.acc.add(EMPTY_SAMPLE, (now - metrics.lastAt) / 1000);
      metrics.lastAt = now;
      yield* emitMetrics(session, metrics);
    });

  /**
   * Замеры, пока игра идёт: база `gpu_total` (занятая на карте память) — на
   * старте игры, затем замер по сетке METRICS_SAMPLE от старта игры (время
   * самого замера — docker и два nvidia-smi — не сдвигает сетку; замер дольше
   * периода — следующий сразу) и отчёт, как только с прошлого прошло
   * METRICS_REPORT (по часам, а не по числу замеров). Прерывается вместе с
   * `watchGame` (scope `lifecycle`).
   */
  const sampleGame = (session: Session, metrics: GameMetrics) =>
    Effect.gen(function* () {
      const samplePeriod = Duration.toMillis(METRICS_SAMPLE);
      const reportPeriod = Duration.toMillis(METRICS_REPORT);
      const startedAt = metrics.lastAt;
      let nextSampleAt = startedAt + samplePeriod;
      let nextReportAt = startedAt + reportPeriod;
      const baseline = (yield* gpuNow).usedBytes;
      const state = { prev: yield* statsOf(session, []), failing: "" };
      while (true) {
        const wait = nextSampleAt - (yield* Clock.currentTimeMillis);
        if (wait > 0) yield* Effect.sleep(Duration.millis(wait));
        const sample = yield* takeSample(session, baseline, state);
        // Итог уже отправлен (игра закрылась) — дальше не считаем.
        if (session.metrics !== metrics) return;
        const now = yield* Clock.currentTimeMillis;
        metrics.acc.add(sample, (now - metrics.lastAt) / 1000);
        metrics.lastAt = now;
        nextSampleAt = Math.max(nextSampleAt + samplePeriod, now);
        if (now >= nextReportAt) {
          yield* emitMetrics(session, metrics);
          nextReportAt += reportPeriod;
          if (nextReportAt <= now) nextReportAt = now + reportPeriod;
        }
      }
    });

  /**
   * Чем закончилась игра: файл `cg-game-exit`; нет или не прочитался —
   * `unknown`. У EGS-игры ещё и особая причина (`parseEgsExitReason`).
   */
  const gameEnd = (
    session: Session,
  ): Effect.Effect<{ end: GameEnd; endReason?: GameEndReason }> =>
    exec(session, commands.gameExit).pipe(
      Effect.map(({ exitCode, stdout }) => {
        if (exitCode !== 0) return { end: "unknown" as const };
        const endReason = isEgs(session)
          ? parseEgsExitReason(stdout)
          : undefined;
        return {
          end: parseGameExit(stdout),
          ...(endReason !== undefined ? { endReason } : {}),
        };
      }),
      Effect.orElseSucceed(() => ({ end: "unknown" as const })),
    );

  /**
   * Следит за процессом игры, пока он не завершится (после запуска). С
   * запуском игры начинаются замеры её ресурсов (`sampleGame`), итог замеров
   * уходит перед `GameState` о выходе.
   */
  const watchGame = (session: Session) =>
    Effect.gen(function* () {
      while (true) {
        const alive = yield* gameAlive(session).pipe(
          Effect.catchTag(["DockerError", "CheckFailed"], (error) =>
            Effect.logWarning("Game check failed", {
              sessionId: session.sessionId,
              error: error.message,
            }).pipe(Effect.as(session.gameRunning)),
          ),
        );
        if (alive !== session.gameRunning) {
          // Игра закрылась сама: обёртка уже записала код (её процесс — потомок
          // `reaper`, по которому pgrep видит игру).
          const end = alive ? undefined : yield* gameEnd(session);
          const now = yield* Clock.currentTimeMillis;
          // Состояние и отчёт — без точки прерывания между ними: StopSession в этот
          // момент видит уже запущенную игру (и закроет её, и подождёт облако).
          // Игра запущена — этап не раньше `prepare`, даже если скрипт этапов
          // молчит (старый образ): иначе сайт показывал бы «Запускаем Steam» поверх игры.
          // У своей игры Steam нет: обёртка жива — сразу `loading`.
          // Итог замеров — до `GameState` о выходе (строка замеров уже есть,
          // когда оркестратор узнаёт о конце игры).
          yield* Effect.uninterruptible(
            Effect.suspend(() => {
              session.gameRunning = alive;
              if (alive)
                session.metrics = {
                  acc: new MetricsAccumulator(),
                  lastAt: now,
                };
              return Effect.andThen(
                alive
                  ? reportStage(session, isOwn(session) ? "loading" : "prepare")
                  : finalMetrics(session),
                emit({
                  _tag: "GameState",
                  sessionId: session.sessionId,
                  running: alive,
                  ...end,
                }),
              );
            }),
          );
          if (session.metrics !== undefined)
            yield* Effect.forkScoped(sampleGame(session, session.metrics));
          yield* Effect.logInfo(alive ? "Game started" : "Game exited", {
            sessionId: session.sessionId,
          });
          if (!alive) return;
        }
        // Игра идёт: база облака — на этот опрос. Прервано остановкой — базу снимет
        // finish прямо перед SIGTERM. У своей игры и у EGS-игры облака нет.
        if (alive && !isOwn(session) && !isEgs(session))
          session.cloudBaseline = yield* cloudCount(session);
        yield* Effect.sleep(GAME_POLL);
      }
    });

  /**
   * Отчёт об этапе, если он дальше отправленного (этапы только вперёд).
   * `dialog` — явно включить поле `SessionStage.dialog` в этот отчёт (задача
   * 4, окно Steam-клиента на `visible`); нет — поле не шлётся (как раньше).
   */
  const reportStage = (
    session: Session,
    stage: SessionStage,
    dialog?: string | null,
  ) =>
    Effect.suspend(() => {
      if (stageRank(stage) <= stageRank(session.stage)) return Effect.void;
      session.stage = stage;
      return Effect.logInfo("Session stage", {
        sessionId: session.sessionId,
        stage,
      }).pipe(
        Effect.andThen(
          emit({
            _tag: "SessionStage",
            sessionId: session.sessionId,
            stage,
            ...(dialog === undefined ? {} : { dialog }),
          }),
        ),
      );
    });

  /**
   * Обновляет сглаженное окно Steam-клиента (`Session.dialog`) по наблюдению
   * этого опроса и логирует появление/исчезновение (задача 4). На `visible`
   * с окном, которое ещё не сброшено сглаживанием, — один отчёт `SessionStage`
   * с `dialog: null` вместо отдельного «пропало» (Review Focus 4); иначе —
   * обычный `reportStage`, и, если `current` сменился на этом опросе, но этап
   * не продвинулся вперёд, — отдельный отчёт мимо проверки «только вперёд»
   * (используется уже известный этап сессии, а до первого известного этапа —
   * этап этого самого опроса).
   */
  const updateStage = (
    session: Session,
    stage: SessionStage,
    observedDialog: string | null,
  ) =>
    Effect.suspend(() => {
      const dialog = nextDialog(session.dialog, observedDialog);
      const prevCurrent = session.dialog.current;
      const movesForward = stageRank(stage) > stageRank(session.stage);
      // `visible` закрывает ещё не сглаженное окно сразу, одним отчётом —
      // не дожидаясь 2 опросов подряд без окна (Review Focus 4).
      const forcedClose =
        movesForward && stage === "visible" && dialog.current !== null;
      session.dialog = forcedClose ? initialDialogState : dialog;
      const current = forcedClose ? null : dialog.current;
      const changed = current !== prevCurrent;

      const changeLog = !changed
        ? Effect.void
        : current !== null
          ? Effect.logInfo("Steam dialog appeared", {
              sessionId: session.sessionId,
              title: current,
            })
          : Effect.logInfo("Steam dialog gone", {
              sessionId: session.sessionId,
              title: prevCurrent,
            });

      if (forcedClose)
        return changeLog.pipe(
          Effect.andThen(reportStage(session, "visible", null)),
        );
      // На `visible` поле `dialog` шлём всегда (даже без изменения этой
      // сессии): после перезапуска агента `current` снова `null`, и если
      // оркестратор ещё держит прошлый заголовок — без явного `null` здесь
      // он никогда не узнает, что окно закрыто (Review F3).
      if (movesForward)
        return changeLog.pipe(
          Effect.andThen(
            reportStage(
              session,
              stage,
              stage === "visible" ? null : changed ? current : undefined,
            ),
          ),
        );
      if (changed)
        return changeLog.pipe(
          Effect.andThen(
            emit({
              _tag: "SessionStage",
              sessionId: session.sessionId,
              stage: session.stage ?? stage,
              dialog: current,
            }),
          ),
        );
      return changeLog;
    });

  /**
   * Опрос этапа запуска до `visible`; этап долго не меняется — реже. Сбой
   * проверки (таймаут, код выхода, непонятный ответ) — предупреждение, опрос
   * продолжается. Скрипта нет или он не исполняемый (код 126/127, старый
   * образ) — одно предупреждение, и опрос
   * заканчивается: этап `prepare` (своя игра — `loading`) тогда сообщит
   * `watchGame`. Контейнера нет — опрос молча заканчивается: сбой сессии
   * решают проверки Selkies и игры. Своя игра и EGS-игра: `cg-session-stage
   * --own`/`--egs` печатают и `computer` (обёртки ещё нет) — это ответ, а не
   * сбой. Код 2 на `--own` (непонятный аргумент) — образ сессии без своих
   * игр: его `cg-launch` не знает `CG_GAME` и запускает Steam, игры не будет —
   * `Abort` (`ownGameMissing`). Код 2 на `--egs` по той же причине — у скрипта
   * нет ветки `--egs` (старый образ без поддержки EGS), он пробует разобрать
   * `--egs` как числовой appid и падает на этом — `Abort` (`egsUnsupported`).
   * У Steam-игры код 2 — обычный сбой проверки.
   */
  const watchStage = (session: Session) =>
    Effect.gen(function* () {
      let seen = session.stage;
      let seenAt = yield* Clock.currentTimeMillis;
      while (true) {
        const polled = yield* docker
          .exec(session.name, gameCommands(session).stage, {
            timeout: STAGE_CHECK_TIMEOUT,
          })
          .pipe(
            Effect.flatMap(
              ({
                exitCode,
                stdout,
              }): Effect.Effect<
                { stage: SessionStage; dialog: string | null } | "missing",
                Abort | CheckFailed
              > => {
                const { stage, dialog } = parseStageOutput(stdout);
                if (exitCode === 126 || exitCode === 127)
                  return Effect.succeed("missing" as const);
                if (exitCode === 2 && isOwn(session))
                  return Effect.logError(
                    "Session image has no own-game support: cg-session-stage --own exited with 2",
                    { sessionId: session.sessionId },
                  ).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Abort({
                          reason: failReasons.ownGameMissing,
                          cause: "session image without own-game support",
                        }),
                      ),
                    ),
                  );
                if (exitCode === 2 && isEgs(session))
                  return Effect.logError(
                    "Session image has no EGS support: cg-session-stage --egs exited with 2",
                    { sessionId: session.sessionId },
                  ).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Abort({
                          reason: failReasons.egsUnsupported,
                          cause: "session image without EGS support",
                        }),
                      ),
                    ),
                  );
                return exitCode === 0 &&
                  (isScriptStage(stage) ||
                    ((isOwn(session) || isEgs(session)) &&
                      stage === "computer"))
                  ? Effect.succeed({ stage: stage as SessionStage, dialog })
                  : Effect.fail(
                      new CheckFailed({
                        message: `cg-session-stage exited with ${exitCode}: ${JSON.stringify(stage.slice(0, 40))}`,
                      }),
                    );
              },
            ),
            Effect.catchTag(["DockerError", "CheckFailed"], (error) =>
              error._tag === "DockerError" && isGone(error)
                ? Effect.succeed("gone" as const)
                : Effect.logWarning("Stage check failed", {
                    sessionId: session.sessionId,
                    error: error.message,
                  }).pipe(Effect.as(undefined)),
            ),
          );
        if (polled === "gone") return;
        if (polled === "missing")
          return yield* Effect.logWarning(
            "Stage script is missing, stage polling stopped",
            { sessionId: session.sessionId },
          );
        if (polled !== undefined)
          yield* updateStage(session, polled.stage, polled.dialog);
        if (session.stage === "visible") return;
        const now = yield* Clock.currentTimeMillis;
        if (session.stage !== seen) {
          seen = session.stage;
          seenAt = now;
        }
        yield* Effect.sleep(
          now - seenAt >= Duration.toMillis(STAGE_SLOW_AFTER)
            ? STAGE_SLOW_POLL
            : STAGE_POLL,
        );
      }
    });

  /**
   * Посеянный вход: Steam не принял его (`awaitSteamLogon` — `notAccepted`) —
   * то же предупреждение, что у установщика (по нему ищут в логах), без имени
   * аккаунта и токена. Сессию не трогает. Сбой чтения журнала — предупреждение,
   * опрос продолжается, но само предупреждение — не чаще раза за наблюдение
   * (иначе при застрявшем контейнере оно сыпалось бы раз в `LOGIN_LOG_POLL` до
   * `SEEDED_LOGIN_TIMEOUT`); контейнера нет — наблюдение молча кончается.
   */
  const watchSeededLogin = (session: Session, offset: number) =>
    Effect.gen(function* () {
      const readFailureLogged = yield* Ref.make(false);
      return yield* awaitSteamLogon({
        read: docker.exec(session.name, connectionLogTail(offset)).pipe(
          Effect.map(({ stdout }) => stdout),
          Effect.catchTag("DockerError", (error) =>
            isGone(error)
              ? Effect.fail(error)
              : Ref.getAndSet(readFailureLogged, true).pipe(
                  Effect.flatMap((alreadyLogged) =>
                    alreadyLogged
                      ? Effect.void
                      : Effect.logWarning(
                          "Reading the Steam connection log failed",
                          {
                            sessionId: session.sessionId,
                            error: error.message,
                          },
                        ),
                  ),
                  Effect.as(""),
                ),
          ),
        ),
        poll: LOGIN_LOG_POLL,
        logTimeout: LOGIN_LOG_TIMEOUT,
        loginTimeout: SEEDED_LOGIN_TIMEOUT,
      });
    }).pipe(
      Effect.flatMap((outcome) =>
        outcome === "notAccepted"
          ? Effect.logWarning("Seeded Steam login was not accepted", {
              sessionId: session.sessionId,
              appId: session.appId,
            })
          : Effect.void,
      ),
      Effect.catchTag("DockerError", () => Effect.void),
    );

  /**
   * Маркер облака вырос относительно базы (ждём до CLOUD_TIMEOUT). База неизвестна —
   * сравнивать не с чем: ждём всё время (Steam успеет выгрузить) и сообщаем `false`.
   */
  const waitCloud = (session: Session, baseline: CloudCount) =>
    Effect.gen(function* () {
      if (baseline === "unknown") return yield* Effect.never;
      while (true) {
        const count = yield* cloudCount(session);
        if (count !== "unknown" && count > baseline) return true;
        yield* Effect.sleep(CLOUD_POLL);
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: CLOUD_TIMEOUT,
        orElse: () => Effect.succeed(false),
      }),
    );

  /** Бежит до конца `effect` или до `StopSession`, что раньше. */
  const untilStop = <A, E, R>(
    session: Session,
    effect: Effect.Effect<A, E, R>,
  ) =>
    Effect.raceFirst(
      effect.pipe(Effect.map((value) => ({ stopped: false as const, value }))),
      Deferred.await(session.stopRequested).pipe(
        Effect.as({ stopped: true as const }),
      ),
    );

  /** Убрать слои; не вышло — только лог (при старте агента уберутся как осиротевшие). */
  const cleanupLogged = (overlays: Overlays) =>
    cleanup(overlays).pipe(
      withServices,
      Effect.catchTag("OverlayError", (error) =>
        Effect.logWarning("Removing session layers failed", {
          id: overlays.id,
          operation: error.operation,
          error: error.message,
        }),
      ),
    );

  /**
   * Контейнер остановлен и остаётся вместе со слоями: снять с них метку
   * `volatile`, чтобы `docker start` смонтировал их снова. Не вышло — только лог
   * (при старте агент повторит для всех остановленных сессий).
   */
  const keepStopped = (sessionId: string, overlays: Overlays) =>
    unmarkVolatile(overlays).pipe(
      withServices,
      Effect.catchTag("OverlayError", (error) =>
        Effect.logWarning("Unmarking kept session layers failed", {
          sessionId,
          operation: error.operation,
          error: error.message,
        }),
      ),
    );

  /**
   * Убрать пароль сессии, главный ключ Selkies и токены владельца из
   * маскирования (`LogSink.removeSecret`) — после `tails.finish` они больше
   * не нужны (строки уже маскированы при вставке), а держать их в списке
   * секретов — лишний риск и лишняя работа `maskSecrets` на каждой будущей
   * строке другой сессии (итоговое ревью, Important I3; задача 4 — тот же
   * принцип для `masterToken`/`access.tokens`).
   * Нет сервиса логов, или у сессии не было известного секрета — no-op;
   * `removeSecret` сам по себе не падает на повторном вызове (retry `cleanupOnce`).
   */
  const removeSessionSecret = (session: Session) =>
    Effect.serviceOption(LogSink).pipe(
      Effect.map((sink) => {
        if (Option.isNone(sink)) return;
        if (session.password !== undefined)
          sink.value.removeSecret(session.password);
        if (session.masterToken !== undefined)
          sink.value.removeSecret(session.masterToken);
        for (const entry of session.access?.tokens ?? [])
          sink.value.removeSecret(Redacted.value(entry.token));
      }),
    );

  /**
   * Одна попытка убрать контейнер (`CleanupMode`); `false` — не вышло (лог).
   * `remove`: `rm -f` (kill + remove) → тома и scratch; `stop`: штатный `stop`
   * → снять `volatile` со слоёв (сбой этого — только лог, см. `keepStopped`).
   */
  const cleanupOnce = (session: Session, mode: CleanupMode) =>
    (mode === "remove"
      ? (session.tails?.finish ?? Effect.void).pipe(
          Effect.andThen(removeSessionSecret(session)),
          Effect.andThen(docker.remove(session.name)),
          Effect.andThen(cleanup(session.overlays).pipe(withServices)),
        )
      : (session.tails?.finish ?? Effect.void).pipe(
          Effect.andThen(removeSessionSecret(session)),
          Effect.andThen(docker.stop(session.name, STOP_TIMEOUT_SEC)),
          Effect.andThen(keepStopped(session.sessionId, session.overlays)),
        )
    ).pipe(
      Effect.as(true),
      Effect.catchTag(["DockerError", "OverlayError"], (error) =>
        Effect.logWarning("Session container cleanup failed, retrying", {
          sessionId: session.sessionId,
          container: session.name,
          mode,
          error: error.message,
        }).pipe(Effect.as(false)),
      ),
    );

  /**
   * Конец сессии: убрать контейнер (`mode`) и сообщить итог `report`. Первая
   * попытка удалась — сессия уходит из `sessions`, затем `report`. Нет —
   * `report` сразу с `cleanupPending: true` (игрок видит конец сессии), а
   * попытки повторяются каждые `CLEANUP_RETRY`, после `CLEANUP_GIVE_UP` — лог
   * `session-container-stuck` (один раз) и попытки каждые `CLEANUP_STUCK_RETRY`,
   * пока контейнер не уберётся: всё это время сессия в `sessions` — её называет
   * heartbeat, и оркестратор держит слот (порт и GPU ещё у контейнера).
   * Убрали — сессия уходит из `sessions`, ближайший heartbeat без неё выпускает
   * слот. Proton создавал префикс игры (`compatdata/<appId>` в upper слоя apps)
   * и контейнер удалён после `Stopped` — в фоне проверяется шаблон префикса этой
   * игры (`PrefixTemplates.ensure`: нет или устарел — собрать).
   */
  const settle = (session: Session, mode: CleanupMode, report: Outcome) =>
    Effect.gen(function* () {
      const protonUsed =
        mode === "remove" &&
        report._tag === "Stopped" &&
        existsSync(
          join(
            session.overlays.apps.upper,
            "compatdata",
            String(session.appId),
          ),
        );
      const startedAt = yield* Clock.currentTimeMillis;
      let done = yield* cleanupOnce(session, mode);
      if (done) {
        sessions.delete(session.sessionId);
        yield* emit(report);
      } else {
        yield* emit({ ...report, cleanupPending: true });
        let stuck = false;
        while (!done) {
          yield* Effect.sleep(stuck ? CLEANUP_STUCK_RETRY : CLEANUP_RETRY);
          done = yield* cleanupOnce(session, mode);
          const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
          if (
            !done &&
            !stuck &&
            elapsed >= Duration.toMillis(CLEANUP_GIVE_UP)
          ) {
            yield* Effect.logError("session-container-stuck", {
              sessionId: session.sessionId,
              container: session.name,
              mode,
            });
            stuck = true;
          }
        }
        sessions.delete(session.sessionId);
      }
      if (done && protonUsed)
        yield* Effect.forkIn(templates.ensure(session.appId), scope);
    }).pipe(
      // Закрыть собственный скоуп сессии на любом исходе — форкнутые в него
      // хвосты журналов останавливаются вместе с ним (ревью Task 6, Issue
      // #2), в т.ч. на пути adoptSaved, который вызывает settle напрямую,
      // минуя lifecycle.
      Effect.ensuring(Scope.close(session.scope, Exit.void)),
    );

  /** Метка `profile-saved`; не записалась — только предупреждение. */
  const markProfileSaved = (sessionId: string) =>
    Effect.try(() =>
      writeFileSync(profileSavedMarker(config, sessionId), ""),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Writing the profile-saved marker failed", {
          sessionId,
          error: String(error),
        }),
      ),
    );

  /**
   * Остановка: облако (если игра шла) → профиль → метка `profile-saved` →
   * штатный stop (его сбой — только лог) → `settle` в режиме `remove` (контейнер
   * и слои) → `Stopped`. Профиль не сохранён (в том числе коммит отклонён: база
   * устарела) — `settle` в режиме `stop`: контейнер только останавливается и
   * вместе со слоями остаётся (`profile-unsaved` в логе), следующая сессия
   * получит предыдущую версию профиля. Зависшую остановку повторяет `settle`.
   * Своя игра: без облака и без Steam — закрыть игру и сразу снять профиль.
   */
  const finish = (session: Session) =>
    Effect.gen(function* () {
      session.phase = "stopping";
      // Явная остановка (StopSession подхвачен гонкой) против игры, которая
      // вышла сама (watchGame завершился первым) — для лога.
      const stopRequested = yield* Deferred.isDone(session.stopRequested);
      const reason = stopRequested ? "stopRequested" : "gameExited";
      let cloudSynced = false;
      if (session.gameRunning) {
        // Остановка посреди игры — итог замеров (игра закрылась сама — его уже
        // отправил watchGame).
        yield* finalMetrics(session);
        // StopSession посреди игры: база — прямо перед SIGTERM (всё выгруженное
        // во время игры уже в ней), затем закрыть игру штатно, тогда Steam выгрузит
        // сохранения («AC Exit»). У своей игры и у EGS-игры облака нет.
        if (!isOwn(session) && !isEgs(session))
          session.cloudBaseline = yield* cloudCount(session);
        yield* exec(session, gameCommands(session).closeGame).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Closing the game failed", {
              sessionId: session.sessionId,
              error: error.message,
            }),
          ),
        );
        // Своя игра дописывает сохранения по SIGTERM; EGS-игру `cg-egs-close`
        // просто прибивает (`wineserver -k`), без гарантии сохранения. В обоих
        // случаях профиль снимаем только после выхода обёртки `cg-game-exit`.
        if (isOwn(session) || isEgs(session)) yield* awaitGameExit(session);
      }
      if (session.cloudBaseline !== undefined)
        cloudSynced = yield* waitCloud(session, session.cloudBaseline);
      const saved = yield* saveProfile({
        container: session.name,
        userId: session.userId,
        baseVersion: session.baseVersion,
        steamLoginSeeded: session.seeded,
        ...(session.seedPutAt !== undefined
          ? { steamLoginPutAt: session.seedPutAt }
          : {}),
        // Своя игра и EGS-игра шли без Steam: закрывать нечего, параметров запуска нет.
        ...(isOwn(session) || isEgs(session)
          ? { shutdownSteam: false }
          : {
              // Steam уже закрыт: обёртка игры не должна попасть в профиль.
              beforePack: clearLaunchOptions({
                container: session.name,
                appId: session.appId,
              }).pipe(
                Effect.catchTag("SeedError", (error) =>
                  Effect.logWarning(
                    "Restoring the game launch options failed",
                    {
                      sessionId: session.sessionId,
                      error: error.message,
                    },
                  ),
                ),
              ),
            }),
        ...(session.loginResetAt !== undefined
          ? { steamLoginResetAt: session.loginResetAt }
          : {}),
      }).pipe(withServices, Effect.result);
      const profileSaved = Result.isSuccess(saved);
      const stopped: Outcome = {
        _tag: "Stopped",
        sessionId: session.sessionId,
        cloudSynced,
        profileSaved,
      };
      // До `settle`: с повторами уборки он может идти долго (зависший контейнер).
      yield* Effect.logInfo("Session stopped", {
        sessionId: session.sessionId,
        reason,
        cloudSynced,
        profileSaved,
      });
      if (Result.isFailure(saved)) {
        yield* Effect.logError("profile-unsaved", {
          sessionId: session.sessionId,
          userId: session.userId,
          container: session.name,
          stage: saved.failure.stage,
          error: saved.failure.message,
        });
        yield* settle(session, "stop", stopped);
      } else {
        yield* markProfileSaved(session.sessionId);
        yield* docker.stop(session.name, STOP_TIMEOUT_SEC).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Stopping session container failed", {
              sessionId: session.sessionId,
              error: error.message,
            }),
          ),
        );
        yield* settle(session, "remove", stopped);
      }
    });

  /**
   * Сбой: контейнер и слои убрать (слот и UDP-порт свободны), затем `Failed`.
   * После готовности стрима пользователь мог играть: такой контейнер только
   * останавливается и остаётся вместе со слоями. Зависшую уборку повторяет `settle`.
   */
  const fail = (session: Session, abort: Abort) =>
    Effect.gen(function* () {
      // После готовности стрима в upper-слоях могут быть несохранённые данные игры.
      const keep = session.phase !== "starting";
      yield* Effect.logError("Session failed", {
        sessionId: session.sessionId,
        reason: abort.reason,
        cause: abort.cause,
      });
      const failed: Outcome = {
        _tag: "Failed",
        sessionId: session.sessionId,
        reason: abort.reason,
      };
      if (keep) {
        yield* Effect.logError("profile-unsaved", {
          sessionId: session.sessionId,
          userId: session.userId,
          container: session.name,
        });
        return yield* settle(session, "stop", failed);
      }
      if (session.created) return yield* settle(session, "remove", failed);
      // Слои убираем, только если контейнера с этим именем нет вовсе: иначе
      // они его (например, остановленного с несохранённым профилем).
      const existing = yield* docker
        .inspect(session.name)
        .pipe(Effect.orElseSucceed(() => "unknown" as const));
      if (existing === undefined) yield* cleanupLogged(session.overlays);
      else
        yield* Effect.logWarning(
          "Leaving a container this session did not create",
          { sessionId: session.sessionId, name: session.name },
        );
      sessions.delete(session.sessionId);
      yield* emit(failed);
    });

  /**
   * Шаги Steam в созданном контейнере (до старта): стирание входа → посев →
   * обёртка в параметрах запуска → смещение журнала подключения. У своей игры
   * их нет.
   */
  const prepareSteam = (
    session: Session,
    steamLogin: SteamLoginSeed | null,
    steamLoginResetAt: string | undefined,
  ) =>
    Effect.gen(function* () {
      if (steamLoginResetAt !== undefined) {
        yield* clearSteamLogin({ container: session.name }).pipe(
          withServices,
          Effect.mapError(
            (cause) => new Abort({ reason: failReasons.profileRestore, cause }),
          ),
        );
        session.loginResetAt = steamLoginResetAt;
      }
      if (steamLogin !== null) {
        yield* seedSteamLogin({
          container: session.name,
          seed: steamLogin,
        }).pipe(
          withServices,
          Effect.mapError(
            (cause) => new Abort({ reason: failReasons.profileRestore, cause }),
          ),
        );
        session.seeded = true;
        session.seedPutAt = steamLogin.putAt;
      }
      // Выключает предкомпиляцию шейдеров Vulkan Steam (блокирующее окно
      // «Processing Vulkan shaders … Skip» при старте игры) — в каждой
      // Steam-сессии, независимо от посева входа; не вышло — только
      // предупреждение, окно может появиться.
      yield* disableShaderPreCaching({ container: session.name }).pipe(
        withServices,
        Effect.catchTag("SeedError", (error) =>
          Effect.logWarning("Disabling Steam shader pre-caching failed", {
            sessionId: session.sessionId,
            error: error.message,
          }),
        ),
      );
      // Обёртка `cg-game-exit` в параметрах запуска игры (§4.2); не вышло —
      // игра идёт без неё, её конец будет `unknown`.
      yield* setLaunchOptions({
        container: session.name,
        appId: session.appId,
      }).pipe(
        withServices,
        Effect.catchTag("SeedError", (error) =>
          Effect.logWarning("Setting the game launch options failed", {
            sessionId: session.sessionId,
            error: error.message,
          }),
        ),
      );
      // Журнал дописывается и в шаблоне клиента уже есть строки: ответ на
      // посев — только после этого смещения. Не узнали — сессия идёт без
      // наблюдения за посевом.
      if (session.seeded)
        session.loginLogOffset = yield* docker
          .archiveSize(session.name, CONNECTION_LOG)
          .pipe(
            Effect.catchTag("DockerError", (error) =>
              isGone(error)
                ? Effect.succeed(0)
                : Effect.logWarning(
                    "Reading the Steam connection log size failed",
                    {
                      sessionId: session.sessionId,
                      error: error.message,
                    },
                  ).pipe(Effect.as(undefined)),
            ),
          );
    });

  /**
   * Новый контейнер: слои → create → код обмена EGS (только у EGS-игры,
   * секрет кладётся файлом, не в env/метки) → профиль → шаги Steam
   * (`prepareSteam`, только у Steam-игры) → start.
   */
  const launch = (
    session: Session,
    spec: ContainerSpec,
    profile: ProfileRef | null,
    steamLogin: SteamLoginSeed | null,
    steamLoginResetAt: string | undefined,
    egs: EgsLaunch | undefined,
    password: string,
    masterToken: string | undefined,
    access: Session["access"],
  ) =>
    Effect.gen(function* () {
      const dockerStart = (cause: unknown) =>
        new Abort({ reason: failReasons.dockerStart, cause });
      yield* reportStage(session, "computer");
      yield* prepare(session.overlays).pipe(
        withServices,
        Effect.mapError(dockerStart),
      );
      yield* docker.create(spec).pipe(Effect.mapError(dockerStart));
      session.created = true;
      // Метка общей клавиатуры (задача 1) лежит на образе, не на спеке
      // контейнера, которую строит сам агент — читаем её один раз здесь,
      // сразу после создания контейнера. Сбой inspect не валит сессию:
      // просто считаем клавиатуру не общей, как у старого образа.
      const inspected = yield* docker.inspect(session.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Reading shared-keyboard label failed", {
            sessionId: session.sessionId,
            error: error.message,
          }).pipe(Effect.as(undefined)),
        ),
      );
      session.sharedKeyboard = inspected?.labels[SHARED_KEYBOARD_LABEL] === "1";
      // Код обмена EGS, профиль, посев входа и старт — по одному монтированию
      // volatile-слоёв: любой putArchive в незапущенный контейнер вне holdVolumes
      // сам смонтирует и размонтирует слои, и docker start упадёт с EINVAL.
      const from = yield* Effect.scoped(
        Effect.gen(function* () {
          // withServices заменил бы весь контекст вместе со Scope.
          yield* holdVolumes(session.overlays).pipe(
            Effect.provideService(AgentConfig, config),
            Effect.provideService(DockerClient, docker),
            Effect.mapError(dockerStart),
          );
          if (egs !== undefined)
            yield* putExchangeCode(docker, session.name, egs.exchangeCode).pipe(
              Effect.mapError(dockerStart),
            );
          const from = yield* restoreProfile({
            container: session.name,
            userId: session.userId,
            profile,
          }).pipe(
            withServices,
            Effect.mapError(
              (cause) =>
                new Abort({
                  reason:
                    cause.stage === "size"
                      ? failReasons.profileTooLarge
                      : failReasons.profileRestore,
                  cause,
                }),
            ),
          );
          if (!isOwn(session) && !isEgs(session))
            yield* prepareSteam(session, steamLogin, steamLoginResetAt);
          yield* docker.start(session.name).pipe(Effect.mapError(dockerStart));
          // Своя игра и EGS-игра: этап остаётся `computer`, пока нет обёртки
          // игры (`cg-session-stage --own`/`--egs`).
          if (!isOwn(session) && !isEgs(session))
            yield* reportStage(session, "steam");
          return from;
        }),
      );
      yield* Effect.logInfo("Session container started", {
        sessionId: session.sessionId,
        slot: session.slot,
        profile: from,
        steamLoginSeeded: session.seeded,
        steamLoginCleared: session.loginResetAt !== undefined,
      });
      // Пароль контейнера — секрет: маскируется в отданных строках, пока
      // сервис есть. До `startTails` (итоговое ревью, Important I3) — иначе
      // первые строки хвоста (контейнер уже стартовал со своим `PASSWD` в
      // env, что-то могло успеть попасть в stdout до того, как секрет
      // зарегистрирован) уходят немаскированными.
      const sink = yield* Effect.serviceOption(LogSink);
      if (Option.isSome(sink)) sink.value.addSecret(password);
      session.password = password;
      // Главный ключ Selkies и токен владельца (если оркестратор прислал
      // `streamToken`) — секреты той же жизни, что и пароль выше (задача 4).
      if (masterToken !== undefined) {
        if (Option.isSome(sink)) sink.value.addSecret(masterToken);
        session.masterToken = masterToken;
      }
      if (access !== undefined) {
        if (Option.isSome(sink))
          for (const entry of access.tokens)
            sink.value.addSecret(Redacted.value(entry.token));
        session.access = access;
      }
      session.tails = yield* startTails({
        container: session.name,
        overlays: session.overlays,
        files: STEAM_LOG_FILES.session,
        meta: { sessionId: session.sessionId },
        fromNow: false,
      }).pipe(
        Effect.provideService(DockerClient, docker),
        Effect.provideService(Scope.Scope, session.scope),
      );
    });

  /** Жизнь сессии: [создание] → готовность Selkies → игра → остановка. */
  const lifecycle = (
    session: Session,
    launchWith:
      | {
          readonly spec: ContainerSpec;
          readonly profile: ProfileRef | null;
          readonly steamLogin: SteamLoginSeed | null;
          readonly steamLoginResetAt: string | undefined;
          readonly egs: EgsLaunch | undefined;
          readonly password: string;
          readonly masterToken: string | undefined;
          readonly access: Session["access"];
        }
      | undefined,
  ) =>
    Effect.gen(function* () {
      if (launchWith !== undefined)
        yield* launch(
          session,
          launchWith.spec,
          launchWith.profile,
          launchWith.steamLogin,
          launchWith.steamLoginResetAt,
          launchWith.egs,
          launchWith.password,
          launchWith.masterToken,
          launchWith.access,
        );
      // Опрос этапов и наблюдение за посеянным входом идут параллельно
      // готовности и игре; scope закрывается (fiber прерван) до finish/fail —
      // после Stopped/Failed этапов нет. Опрос этапов — в гонке с готовностью и
      // игрой: его `Abort` (образ без своих игр) обрывает сессию, а обычный
      // конец опроса (`visible`, скрипта нет) — нет.
      yield* Effect.scoped(
        Effect.gen(function* () {
          // Остановка уже запрошена (подхвачен по StopSession) — без StreamReady.
          if (yield* Deferred.isDone(session.stopRequested)) return;
          if (session.loginLogOffset !== undefined)
            yield* Effect.forkScoped(
              watchSeededLogin(session, session.loginLogOffset),
            );
          yield* Effect.raceFirst(
            Effect.gen(function* () {
              const ready = yield* untilStop(session, waitReady(session));
              if (ready.stopped) return;
              const posted = yield* untilStop(session, postOwnerTable(session));
              if (posted.stopped) return;
              session.phase = "ready";
              yield* emit({
                _tag: "StreamReady",
                sessionId: session.sessionId,
                streamUrl: session.streamUrl,
                protected: session.masterToken !== undefined,
                sharedKeyboard: session.sharedKeyboard,
              });
              // Повтор таблицы токенов — только у защищённой сессии, и в
              // scope самой сессии: fiber остановится вместе с ней (задача 5).
              if (session.masterToken !== undefined)
                yield* Effect.forkIn(repostAccess(session), session.scope);
              yield* untilStop(session, watchGame(session));
            }),
            watchStage(session).pipe(Effect.andThen(Effect.never)),
          );
        }),
      );
      yield* finish(session);
    }).pipe(
      Effect.catchTag("Abort", (abort) => fail(session, abort)),
      // Подстраховка на случай прерывания самого fiber lifecycle снаружи,
      // минуя finish/fail/settle: скоуп сессии (и форкнутые в него хвосты)
      // всё равно закроется (ревью Task 6, Issue #2). `Scope.close` на уже
      // закрытом скоупе безопасен (повторный вызов — no-op).
      Effect.ensuring(Scope.close(session.scope, Exit.void)),
    );

  const register = (
    fields: Pick<
      Session,
      "sessionId" | "userId" | "baseVersion" | "appId" | "slot" | "name"
    > &
      Partial<
        Pick<
          Session,
          | "ownGame"
          | "egs"
          | "created"
          | "phase"
          | "gameRunning"
          | "cloudBaseline"
        >
      >,
  ) =>
    Effect.gen(function* () {
      const session: Session = {
        ...fields,
        ownGame: fields.ownGame,
        egs: fields.egs,
        overlays: sessionLayers(config, fields.sessionId),
        streamUrl: streamUrlFor(fields.sessionId),
        created: fields.created ?? false,
        phase: fields.phase ?? "starting",
        seeded: false,
        seedPutAt: undefined,
        loginLogOffset: undefined,
        loginResetAt: undefined,
        gameRunning: fields.gameRunning ?? false,
        stage: undefined,
        dialog: initialDialogState,
        cloudBaseline: fields.cloudBaseline,
        metrics: undefined,
        stopRequested: yield* Deferred.make<void>(),
        tails: undefined,
        password: undefined,
        masterToken: undefined,
        access: undefined,
        // Перезаписывается на `launch`/`adoptRunning` после реального inspect
        // контейнера — до этого метки не знаем, считаем клавиатуру не общей.
        sharedKeyboard: false,
        scope: yield* Scope.make(),
        accessLock: yield* Semaphore.make(1),
      };
      sessions.set(session.sessionId, session);
      return session;
    });

  /** Почему команду запуска нельзя исполнять (`undefined` — можно). */
  const invalidStart = (command: StartSession) => {
    if (!isValidId(command.sessionId)) return "sessionId";
    if (!isValidId(command.userId)) return "userId";
    if (command.slot < 0 || command.slot >= config.slots) return "slot";
    if (command.udpPort !== config.udpPortBase + command.slot) return "udpPort";
    if (command.egs !== undefined && !isValidId(command.egs.appName))
      return "egs.appName";
    return undefined;
  };

  const start = (command: StartSession) =>
    Effect.gen(function* () {
      const invalid = invalidStart(command);
      if (invalid !== undefined) {
        // Docker не трогаем: значения уходят в имена, тома и пути API.
        yield* Effect.logError("Rejected invalid StartSession", {
          sessionId: command.sessionId,
          field: invalid,
          slot: command.slot,
          udpPort: command.udpPort,
        });
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.invalidCommand,
        });
        return;
      }
      const known = sessions.get(command.sessionId);
      if (known !== undefined) {
        // Повтор StartSession (переотправка оркестратором): второй контейнер не
        // создаём, повторяем текущее состояние.
        yield* Effect.logInfo("StartSession for a known session", {
          sessionId: command.sessionId,
          phase: known.phase,
        });
        if (known.phase === "ready") {
          yield* emit({
            _tag: "StreamReady",
            sessionId: known.sessionId,
            streamUrl: known.streamUrl,
            protected: known.masterToken !== undefined,
            sharedKeyboard: known.sharedKeyboard,
          });
          yield* emit({
            _tag: "GameState",
            sessionId: known.sessionId,
            running: known.gameRunning,
          });
        }
        return;
      }
      // Своя игра — только с пакетом на этом воркере (Docker не трогаем).
      if (
        command.ownGame !== undefined &&
        !Option.match(ownGameSource(config, command.ownGame), {
          onNone: () => false,
          onSome: isDirectory,
        })
      ) {
        yield* Effect.logError("Own game package is missing", {
          sessionId: command.sessionId,
          ownGame: formatOwnGame(command.ownGame),
          gamesDir: Option.getOrUndefined(config.gamesDir),
        });
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.ownGameMissing,
        });
        return;
      }
      // EGS-игра — только с уже установленной игрой на этом воркере (Docker не
      // трогаем), как своя игра выше.
      if (
        command.egs !== undefined &&
        !isDirectory(egsGameDir(config, command.egs.appName))
      ) {
        yield* Effect.logError("EGS game is missing", {
          sessionId: command.sessionId,
          appName: command.egs.appName,
        });
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.ownGameMissing,
        });
        return;
      }
      // Scratch сессий — на общем диске хоста: без запаса места не стартуем.
      if (
        !(yield* hasFreeSpace(freeSpace, config.scratchDir, config.minFreeGb))
      ) {
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.noSpace,
        });
        return;
      }
      const session = yield* register({
        sessionId: command.sessionId,
        userId: command.userId,
        baseVersion: command.profile?.version ?? null,
        appId: command.appId,
        ownGame: command.ownGame,
        egs:
          command.egs !== undefined
            ? { appName: command.egs.appName }
            : undefined,
        slot: command.slot,
        name: containerName(command.sessionId),
      });
      yield* Effect.logInfo("StartSession accepted", {
        sessionId: command.sessionId,
        slot: command.slot,
        udpPort: command.udpPort,
        appId: command.appId,
        ...(command.ownGame !== undefined
          ? { ownGame: formatOwnGame(command.ownGame) }
          : {}),
        profileVersion: command.profile?.version ?? null,
      });
      const password = sessionPassword();
      // Оркестратор прислал токен владельца (задача 4) — агент сам заводит
      // главный ключ Selkies и готовит таблицу «только владелец»; без
      // streamToken сессия идёт без защищённого режима, как раньше.
      const masterToken =
        command.streamToken !== undefined ? streamMasterToken() : undefined;
      const access: Session["access"] =
        command.streamToken !== undefined
          ? {
              version: 0,
              tokens: [
                {
                  token: command.streamToken,
                  role: "controller",
                  slot: 1,
                  mkControl: true,
                },
              ],
            }
          : undefined;
      yield* Effect.forkIn(
        lifecycle(session, {
          spec: sessionSpec(config, command, password, masterToken),
          profile: command.profile,
          steamLogin: command.steamLogin,
          steamLoginResetAt: command.steamLoginResetAt,
          egs: command.egs,
          password,
          masterToken,
          access,
        }),
        scope,
      );
    });

  const stop = (sessionId: string) =>
    Effect.gen(function* () {
      if (!isValidId(sessionId)) {
        yield* Effect.logError(
          "Ignored StopSession with an invalid sessionId",
          {
            sessionId,
          },
        );
        return;
      }
      const session = sessions.get(sessionId);
      if (session !== undefined) {
        yield* Deferred.succeed(session.stopRequested, undefined);
        return;
      }
      // Неизвестная сессия: контейнер с её именем удаляется только штатной
      // остановкой — дом пользователя в его слоях. Запущенный наш (например,
      // `docker stop` не удался при прошлой остановке) подхватывается и
      // останавливается как обычно, с сохранением профиля (`Stopped` отправит
      // finish). Без меток профиля — только остановить. Остановленный не трогаем,
      // кроме контейнера с меткой `profile-saved` (его профиль уже сохранён).
      const name = containerName(sessionId);
      const stopped = emit({
        _tag: "Stopped",
        sessionId,
        cloudSynced: false,
        profileSaved: false,
      });
      yield* Effect.forkIn(
        Effect.gen(function* () {
          const container = yield* docker.inspect(name);
          if (container === undefined) return yield* stopped;
          if (container.labels["cg.session"] !== sessionId) {
            yield* Effect.logWarning(
              "Not touching a container without our session label",
              { sessionId, name },
            );
            return yield* stopped;
          }
          // Профиль уже сохранён (прошлый запуск агента не успел убрать): только
          // убрать, второй раз профиль не снимается.
          if (existsSync(profileSavedMarker(config, sessionId)))
            return yield* adoptSaved(container, sessionId);
          if (!container.running) {
            yield* Effect.logWarning(
              "Keeping a stopped session container (profile-unsaved)",
              { sessionId, name },
            );
            return yield* stopped;
          }
          const adopted = yield* adoptRunning(container, { stop: true });
          if (adopted !== undefined) return;
          yield* Effect.logError("profile-unsaved", {
            sessionId,
            container: name,
            reason: "no profile labels",
          });
          yield* docker.stop(name, STOP_TIMEOUT_SEC);
          yield* keepStopped(sessionId, sessionLayers(config, sessionId));
          yield* stopped;
        }).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Stopping unknown session container failed", {
              sessionId,
              error: error.message,
            }).pipe(Effect.andThen(stopped)),
          ),
        ),
        scope,
      );
    });

  /**
   * Запущенный контейнер `cg.session` под надзор: проверка меток (пользователь и
   * база профиля нужны для сохранения; `cg.own-game` — сессия своей игры),
   * состояние игры и облака, жизненный цикл. `stop` — сразу остановить
   * (штатно, с сохранением профиля). `undefined` — метки испорчены (испорченная
   * `cg.own-game` — с предупреждением) или сессия уже ведётся.
   */
  const adoptRunning = (
    container: ContainerInfo,
    options: { readonly stop: boolean },
  ) =>
    Effect.gen(function* () {
      const sessionId = container.labels["cg.session"] ?? "";
      const userId = container.labels[USER_LABEL] ?? "";
      const baseVersion = parseBaseVersion(
        container.labels[BASE_VERSION_LABEL],
      );
      const slot = Number(container.labels["cg.slot"]);
      const appId = Number(container.labels["cg.app"]);
      const ownGame = parseOwnGame(container.labels[OWN_GAME_LABEL]);
      const egsAppName = container.labels[EGS_GAME_LABEL];
      if (!ownGame.ok) {
        yield* Effect.logWarning(
          "Session container has a broken own-game label",
          {
            sessionId,
            name: container.name,
            label: container.labels[OWN_GAME_LABEL],
          },
        );
        return undefined;
      }
      if (
        !isValidId(sessionId) ||
        !isValidId(userId) ||
        baseVersion === undefined ||
        !Number.isInteger(slot) ||
        !Number.isInteger(appId) ||
        sessions.has(sessionId)
      )
        return undefined;
      const target: Target = {
        name: container.name,
        appId,
        ownGame: ownGame.pkg,
        egs: egsAppName !== undefined ? { appName: egsAppName } : undefined,
      };
      const gameRunning = yield* gameAlive(target).pipe(
        Effect.orElseSucceed(() => false),
      );
      const cloudBaseline =
        gameRunning && !isOwn(target) && !isEgs(target)
          ? yield* cloudCount(target)
          : undefined;
      // Пока шли проверки, сессию мог подхватить параллельный StopSession.
      if (sessions.has(sessionId)) return undefined;
      const session = yield* register({
        sessionId,
        userId,
        baseVersion,
        appId,
        ownGame: ownGame.pkg,
        egs: target.egs,
        slot,
        name: container.name,
        created: true,
        gameRunning,
        cloudBaseline,
      });
      if (options.stop)
        yield* Deferred.succeed(session.stopRequested, undefined);
      yield* Effect.logInfo("Adopted running session container", {
        sessionId,
        slot,
        gameRunning,
        stopping: options.stop,
      });
      // Пароль контейнера (`PASSWD`) — секрет для маскирования, зарегистрированный
      // в LogSink в этом же процессе агента на прошлом `launch` уже потерян
      // (новый процесс после перезапуска): достаём его снова из окружения
      // контейнера. `listByLabel` (вызывающий здесь — `adopt`) не отдаёт
      // `Config.Env`, поэтому читаем его через отдельный `inspect`, не полагаясь
      // на то, чем был вызван `adoptRunning`. До `startTails` (итоговое ревью,
      // Important I3) — по той же причине, что и в `launch`: иначе первые
      // строки хвоста могут уйти немаскированными.
      const inspected = yield* docker
        .inspect(container.name)
        .pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning(
              "Reading adopted container env for secret masking failed",
              { sessionId, error: error.message },
            ).pipe(Effect.as(undefined)),
          ),
        );
      const password = envValue(inspected?.env, "PASSWD");
      const sink = yield* Effect.serviceOption(LogSink);
      if (password !== undefined && Option.isSome(sink))
        sink.value.addSecret(password);
      session.password = password;
      // Главный ключ Selkies (задача 4): тем же путём, что и пароль выше —
      // контейнер уже нёс его в окружении, если прошлый агент включил
      // защищённый режим. Таблицу токенов (`session.access`) агент не знает
      // (новый процесс потерял её, как и всё остальное состояние в памяти) —
      // оставляем `undefined`: POST владельца не шлём повторно, Selkies уже
      // держит свою таблицу с прошлого запуска (задача 5 обновит явно).
      const masterToken = envValue(inspected?.env, "SELKIES_MASTER_TOKEN");
      if (masterToken !== undefined && Option.isSome(sink))
        sink.value.addSecret(masterToken);
      session.masterToken = masterToken;
      // Та же `inspect` — новый запрос к Docker не нужен: метка общей
      // клавиатуры лежит в тех же `Config.Labels`, что и метки `cg.*`.
      session.sharedKeyboard = inspected?.labels[SHARED_KEYBOARD_LABEL] === "1";
      // Контейнер уже шёл до этого запуска агента: хвосты — только с текущего
      // места в файлах/выводе, без старых строк.
      session.tails = yield* startTails({
        container: session.name,
        overlays: session.overlays,
        files: STEAM_LOG_FILES.session,
        meta: { sessionId: session.sessionId },
        fromNow: true,
      }).pipe(
        Effect.provideService(DockerClient, docker),
        Effect.provideService(Scope.Scope, session.scope),
      );
      yield* Effect.forkIn(lifecycle(session, undefined), scope);
      return session;
    });

  /**
   * Контейнер с меткой `profile-saved` (профиль уже сохранён, а убрать его
   * прошлый запуск агента не успел): под надзор в фазе `stopping` и сразу
   * `settle` в режиме `remove` (запущенный — тоже, профиль второй раз не
   * снимается), затем `Stopped`. Метки, кроме `cg.session`, здесь не нужны —
   * испорченные заменяются нулями (их видит только `snapshot`).
   */
  const adoptSaved = (container: ContainerInfo, sessionId: string) =>
    Effect.gen(function* () {
      // Сессию мог уже подхватить параллельный StopSession (после своего inspect).
      if (sessions.has(sessionId)) return;
      const label = (name: string) => {
        const value = Number(container.labels[name]);
        return Number.isInteger(value) ? value : 0;
      };
      const session = yield* register({
        sessionId,
        userId: container.labels[USER_LABEL] ?? "",
        baseVersion:
          parseBaseVersion(container.labels[BASE_VERSION_LABEL]) ?? null,
        appId: label("cg.app"),
        slot: label("cg.slot"),
        name: container.name,
        created: true,
        phase: "stopping",
      });
      yield* Effect.logInfo(
        "Removing a session container with a saved profile",
        {
          sessionId,
          name: container.name,
          running: container.running,
        },
      );
      yield* Effect.forkIn(
        settle(session, "remove", {
          _tag: "Stopped",
          sessionId,
          cloudSynced: false,
          profileSaved: true,
        }),
        scope,
      );
    });

  /**
   * Контейнеры, пережившие перезапуск агента: с меткой `profile-saved` — удалить
   * со слоями (`adoptSaved`), живые подхватить, живые с испорченными метками
   * (MVP-2, без cg.user) убрать. Остановленные без метки не удаляются никогда: в
   * их слоях — несохранённый профиль (`profile-unsaved`).
   */
  const adopt = Effect.gen(function* () {
    const containers = yield* docker.listByLabel("cg.session");
    for (const container of containers) {
      const labelled = container.labels["cg.session"] ?? "";
      if (
        isValidId(labelled) &&
        !sessions.has(labelled) &&
        existsSync(profileSavedMarker(config, labelled))
      ) {
        yield* adoptSaved(container, labelled);
        continue;
      }
      if (!container.running) {
        const sessionId = container.labels["cg.session"] ?? "";
        yield* Effect.logWarning(
          "Keeping stopped session container (profile-unsaved)",
          { name: container.name, sessionId },
        );
        // Агент мог упасть между остановкой и снятием метки volatile.
        if (isValidId(sessionId))
          yield* keepStopped(sessionId, sessionLayers(config, sessionId));
        continue;
      }
      if ((yield* adoptRunning(container, { stop: false })) !== undefined)
        continue;
      yield* Effect.logInfo("Removing leftover session container", {
        name: container.name,
      });
      yield* docker.remove(container.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing leftover container failed", {
            name: container.name,
            error: error.message,
          }),
        ),
      );
    }
  });

  /** Помощники (`cg.helper`) прошлого запуска агента: одноразовые, убрать. */
  const removeHelpers = Effect.gen(function* () {
    for (const helper of yield* docker.listByLabel(HELPER_LABEL))
      yield* docker.remove(helper.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing leftover helper failed", {
            name: helper.name,
            error: error.message,
          }),
        ),
      );
  });

  /**
   * Слои сессий (тома `cg-s-<id>-*` и `<SCRATCH_DIR>/<id>`), у которых контейнера
   * `cg-session-<id>` нет вовсе и которые не под надзором. Слои остановленного
   * контейнера — его, не трогаются.
   */
  const removeOrphanLayers = Effect.gen(function* () {
    const ids = new Set<string>();
    for (const volume of yield* docker.listVolumes("cg.session")) {
      const id = volume.labels["cg.session"] ?? "";
      if (isValidId(id)) ids.add(id);
    }
    const dirs = yield* Effect.try(() =>
      readdirSync(config.scratchDir, { withFileTypes: true }),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Reading the scratch dir failed", {
          scratchDir: config.scratchDir,
          error: String(error),
        }).pipe(Effect.as([])),
      ),
    );
    for (const dir of dirs)
      if (dir.isDirectory() && isValidId(dir.name)) ids.add(dir.name);
    for (const id of ids) {
      // Слои сессии под надзором (например, `adoptSaved`) убирает сама сессия.
      if (sessions.has(id)) continue;
      if ((yield* docker.inspect(containerName(id))) !== undefined) continue;
      yield* Effect.logInfo("Removing orphan session layers", {
        sessionId: id,
      });
      yield* cleanupLogged(sessionLayers(config, id));
    }
  });

  // Помощники — до подхвата: оставшийся hold держит тома смонтированными, а
  // метку volatile снимают только с размонтированных.
  yield* removeHelpers;
  yield* adopt;
  yield* removeOrphanLayers;

  // Heartbeat: все живые сессии, включая создаваемые и останавливаемые.
  yield* Effect.sleep(HEARTBEAT_INTERVAL).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        emit({ _tag: "Heartbeat", sessionIds: [...sessions.keys()] }),
      ),
    ),
    Effect.forever,
    Effect.forkIn(scope),
  );

  return {
    handle: (command) => {
      switch (command._tag) {
        case "StartSession":
          return start(command);
        case "StopSession":
          return stop(command.sessionId);
        case "SetStreamAccess":
          return setStreamAccess(command);
      }
    },
    snapshot: Effect.sync(() =>
      [...sessions.values()].map((session) => ({
        sessionId: session.sessionId,
        slot: session.slot,
        streamUrl: session.streamUrl,
        gameRunning: session.gameRunning,
      })),
    ),
    reports,
    hasStream: (sessionId) => sessions.get(sessionId)?.phase === "ready",
  } satisfies SessionSupervisorShape;
});

export class SessionSupervisor extends Context.Service<
  SessionSupervisor,
  SessionSupervisorShape
>()("@cg/agent/SessionSupervisor") {
  /**
   * Подхватывает контейнеры с меткой `cg.session` при старте, убирает забытых
   * помощников и осиротевшие слои (Docker недоступен — ошибка слоя), запускает
   * heartbeat.
   */
  static readonly layer: Layer.Layer<
    SessionSupervisor,
    DockerError,
    AgentConfig | DockerClient | ProfileStore | ProfileCommitter
  > = Layer.effect(SessionSupervisor, make);
}
