// Отчёты уходят по одному, порядок сохраняется внутри каждого источника.
// `OpenTunnel` уходит TunnelClient в фоне: поток команд он не держит, а каналы
// переживают переподключение. Любой разрыв, в том числе замена соединения
// более новым, — переподключение с паузой.
import {
  type AgentCommand,
  type AgentConnect,
  type AgentReport,
  AgentRpcs,
  FORGET_PROFILE_CAPABILITY,
  LOG_BATCH_MAX_LINES,
  LOGS_CAPABILITY,
  OWN_GAMES_CAPABILITY,
  STREAM_ACCESS_CAPABILITY,
  WINDOWS_CAPABILITY,
} from "@cg/rpc";
import { BunSocket } from "@effect/platform-bun";
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  FiberSet,
  Layer,
  Option,
  Queue,
  Redacted,
  Semaphore,
  Stream,
} from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { AgentConfig } from "./config";
import { Installer } from "./Installer";
import { LogSink } from "./logs/LogSink";
import { OwnGamePlacer } from "./ownGames/OwnGamePlacer";
import { ProfileCommitter } from "./profile/ProfileCommitter";
import { SessionSupervisor } from "./SessionSupervisor";
import { sharedStatus } from "./SharedLibrary";
import { SharedLibraryOps } from "./SharedLibraryOps";
import { TunnelClient } from "./TunnelClient";
import { WorkerMonitor } from "./WorkerMonitor";

export const RECONNECT_MIN = Duration.seconds(1);
export const RECONNECT_MAX = Duration.seconds(30);
/** Соединение прожило столько — пауза перед следующим снова с RECONNECT_MIN. */
export const HEALTHY_CONNECTION = Duration.seconds(60);

/**
 * Итог не заменяет снимок `running`/`installs` при переподключении, а итога
 * удаления игры или версии нет ни в каком снимке. Ответ сверки не итог: после
 * переподключения оркестратор шлёт новую.
 */
export const isTerminal = (report: AgentReport) =>
  report._tag === "Stopped" ||
  report._tag === "Failed" ||
  report._tag === "InstallFinished" ||
  report._tag === "InstallFailed" ||
  report._tag === "GameDeleted" ||
  report._tag === "GameDeleteFailed" ||
  report._tag === "SharedVersionDeleted" ||
  report._tag === "SharedVersionDeleteFailed" ||
  report._tag === "OwnGamePlaced" ||
  report._tag === "OwnGamePlaceFailed" ||
  report._tag === "OwnGameRemoved" ||
  report._tag === "OwnGameRemoveFailed";

export const nextDelay = (delay: Duration.Duration) =>
  Duration.min(Duration.times(delay, 2), RECONNECT_MAX);

/**
 * Чужой или отозванный `WORKER_TOKEN`: быстрый повтор не поможет, в отличие от
 * обрыва связи.
 */
export const isUnauthorized = (exit: Exit.Exit<unknown, unknown>): boolean =>
  Exit.isFailure(exit) &&
  Option.exists(
    Cause.findErrorOption(exit.cause),
    (error) =>
      (error as { readonly _tag?: unknown })._tag === "AgentUnauthorized",
  );

/**
 * Старый оркестратор не знает `agent.logs`, и его `RpcServer` падает дефектом,
 * а не типизированной ошибкой: отличить это от обрыва связи можно только по тексту.
 */
export const isUnknownRpc = (cause: Cause.Cause<unknown>): boolean =>
  Cause.pretty(cause).includes("Unknown request tag");

/** Пачка не прошла кодек и в сеть не ушла: повтор той же пачки не поможет. */
export const isEncodeFailure = (cause: Cause.Cause<unknown>): boolean =>
  Cause.pretty(cause).includes("SchemaError");

export const run = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const supervisor = yield* SessionSupervisor;
  const installer = yield* Installer;
  const shared = yield* SharedLibraryOps;
  const placer = yield* OwnGamePlacer;
  const committer = yield* ProfileCommitter;
  const monitor = yield* WorkerMonitor;
  const tunnels = yield* TunnelClient;
  const sink = yield* LogSink;
  /** В scope слоя: WebSocket стрима живёт всю игру и не рвётся при переподключении команд. */
  const tunnelFibers = yield* FiberSet.make();
  const protocol = RpcClient.layerProtocolSocket().pipe(
    Layer.provide(
      BunSocket.layerWebSocket(config.orchestratorUrl, {
        headers: {
          authorization: `Bearer ${Redacted.value(config.workerToken)}`,
        },
      }),
    ),
    Layer.provide(RpcSerialization.layerNdjson),
  );

  /**
   * Недоставленные итоговые отчёты уходят первыми на следующем соединении.
   * Прочие без связи теряют смысл — их заменяет `running`.
   */
  const carry: Array<AgentReport> = [];

  /** Перекачка идёт всё время жизни агента, и со связью, и без. */
  const outbox = yield* Queue.unbounded<AgentReport>();
  for (const source of [
    supervisor.reports,
    installer.reports,
    shared.reports,
    placer.reports,
    monitor.reports,
  ])
    yield* Queue.take(source).pipe(
      Effect.flatMap((report) => Queue.offer(outbox, report)),
      Effect.forever,
      Effect.forkChild,
    );

  const connection = Effect.gen(function* () {
    /** Сверка живёт, пока живо соединение: её ответ после обрыва уже устарел. */
    const connectionScope = yield* Effect.scope;
    const context = yield* Layer.build(protocol);
    const client = yield* RpcClient.make(AgentRpcs).pipe(
      Effect.provideContext(context),
    );
    yield* committer.attach((payload) =>
      client["agent.profileCommit"](payload),
    );
    const buffered = yield* Queue.clear(outbox);
    carry.push(...buffered.filter(isTerminal));
    const { hardware, versions } = yield* monitor.snapshot;
    const sharedLibrary = yield* sharedStatus(config);
    const payload: AgentConnect = {
      // Оркестратор сверяет, что токен принадлежит именно `workerId`.
      token: config.workerToken,
      workerId: config.workerId,
      publicIp: config.publicIp,
      slots: config.slots,
      udpPortBase: config.udpPortBase,
      running: yield* supervisor.snapshot,
      roles: config.roles,
      installs: installer.running(),
      hardware,
      versions,
      capabilities: [
        LOGS_CAPABILITY,
        STREAM_ACCESS_CAPABILITY,
        OWN_GAMES_CAPABILITY,
        WINDOWS_CAPABILITY,
        FORGET_PROFILE_CAPABILITY,
      ],
      ...(sharedLibrary !== undefined && { sharedLibrary }),
    };
    yield* Effect.logInfo("Connecting to orchestrator", {
      url: config.orchestratorUrl,
      running: payload.running.length,
      roles: payload.roles,
      installs: payload.installs,
      sharedLibrary: payload.sharedLibrary,
    });

    /**
     * Логи — отдельный RPC, чтобы пачки не задерживали отчёты. Без замка
     * `shipLogs` и `FlushLogs` перемешали бы пачки, и пачка с `flushed`
     * перестала бы быть последней.
     */
    const sendLock = yield* Semaphore.make(1);
    /** До переподключения. */
    let logsDisabled = false;

    /**
     * `"disabled"` — выключено этим вызовом, предупредить один раз; `"skip"` —
     * выключено раньше, из `sink` ничего не взято; `"retry"` — строки
     * возвращены в `sink`, перед попыткой подождать.
     */
    type SendOutcome = "ok" | "disabled" | "retry" | "skip";

    /**
     * Взятие, вызов и возврат строк при отказе — одна непрерываемая операция:
     * continuation после `flatMap` сам точка прерывания и при обрыве может не
     * запуститься, унеся пачку. `sink.take()` — первой инструкцией внутри маски,
     * без зазора перед ней. Прерываем только сам RPC, иначе переподключение
     * ждало бы ответа оркестратора до 5 с. Пустая пачка уходит лишь последней
     * в `FlushLogs` — ради метки `flushed`.
     */
    const takeAndSend = (
      max: number,
      flushId?: string,
    ): Effect.Effect<{
      readonly outcome: SendOutcome;
      readonly wasLast: boolean;
    }> =>
      Effect.gen(function* () {
        if (logsDisabled)
          return { outcome: "skip" as SendOutcome, wasLast: false };
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const lines = sink.take(max);
            const wasLast = sink.pending() === 0;
            const isFlushMarker = flushId !== undefined && wasLast;
            if (lines.length === 0 && !isFlushMarker)
              return { outcome: "ok" as SendOutcome, wasLast };
            return yield* restore(
              client["agent.logs"]({
                lines,
                ...(isFlushMarker && { flushed: flushId }),
              }),
            ).pipe(
              Effect.matchCause({
                onFailure: (cause) => {
                  if (isUnknownRpc(cause)) {
                    logsDisabled = true;
                    return { outcome: "disabled" as SendOutcome, wasLast };
                  }
                  if (
                    isEncodeFailure(cause) &&
                    lines.some((line) => line.fields !== undefined)
                  ) {
                    // Текст кодируется всегда, а одна плохая строка с полями
                    // иначе навсегда закрыла бы очередь остальным.
                    sink.putBack(lines.map(({ fields: _, ...line }) => line));
                    return { outcome: "ok" as SendOutcome, wasLast: false };
                  }
                  sink.putBack(lines);
                  return { outcome: "retry" as SendOutcome, wasLast };
                },
                onSuccess: () => ({ outcome: "ok" as SendOutcome, wasLast }),
              }),
            );
          }),
        );
      });

    const shipTick = takeAndSend(LOG_BATCH_MAX_LINES).pipe(sendLock.withPermit);

    /**
     * Раз в 1 с или сразу, если накопилась целая пачка. Любые ошибки тика, даже
     * дефекты, поглощаются: доставка логов не должна прерывать соединение.
     */
    const shipLogs = Effect.gen(function* () {
      while (true) {
        const result = yield* shipTick.pipe(
          Effect.catchCause(() =>
            Effect.succeed({ outcome: "ok" as SendOutcome, wasLast: true }),
          ),
        );
        if (result.outcome === "disabled") {
          yield* Effect.logWarning(
            "Orchestrator does not accept logs, sending disabled until reconnect",
          );
        } else if (result.outcome === "retry") {
          yield* Effect.sleep(Duration.seconds(5));
        }
        if (!logsDisabled && sink.pending() >= LOG_BATCH_MAX_LINES) continue;
        yield* Effect.sleep(Duration.seconds(1));
      }
    });

    /** Последняя пачка, возможно пустая, — с `flushed`. */
    const flushLogs = (flushId: string) =>
      Effect.gen(function* () {
        while (!logsDisabled) {
          const { outcome, wasLast } = yield* takeAndSend(
            LOG_BATCH_MAX_LINES,
            flushId,
          );
          if (outcome === "disabled") {
            yield* Effect.logWarning(
              "Orchestrator does not accept logs, sending disabled until reconnect",
            );
          } else if (outcome === "retry") {
            yield* Effect.sleep(Duration.seconds(5));
          }
          if (wasLast) return;
        }
      }).pipe(sendLock.withPermit);

    const route = (command: AgentCommand) => {
      switch (command._tag) {
        case "InstallGame":
          return installer.install(command);
        case "CancelInstall":
          return installer.cancel(command.jobId);
        case "DeleteGame":
          return installer.deleteGame(command.appId);
        case "OpenTunnel":
          return FiberSet.run(tunnelFibers, tunnels.open(command)).pipe(
            Effect.asVoid,
          );
        case "FlushLogs":
          return flushLogs(command.flushId);
        case "PublishInstall":
          return installer.publish(command.jobId);
        case "DeleteSharedVersion":
          return shared.deleteVersion(command.versionId, command.path);
        case "SweepSharedLibrary":
          // В фоне: сверка большого хранилища не держит следующие команды.
          return Effect.forkIn(shared.sweep(command), connectionScope).pipe(
            Effect.asVoid,
          );
        case "PlaceOwnGame":
          return placer.place(command);
        case "GrantOwnGameSpace":
          return placer.grant(command.copyId);
        case "RemoveOwnGame":
          return placer.remove(command);
        default:
          return supervisor.handle(command);
      }
    };
    const commands = client["agent.connect"](payload).pipe(
      Stream.runForEach((command) =>
        // Тоннелей — десяток на загрузку плеера, список окон открытое меню просит раз в
        // несколько секунд: в обычном логе это шум.
        (command._tag === "OpenTunnel" || command._tag === "SessionWindows"
          ? Effect.logDebug
          : Effect.logInfo)("Command received", {
          command: command._tag,
          id:
            "sessionId" in command
              ? command.sessionId
              : "jobId" in command
                ? command.jobId
                : "flushId" in command
                  ? command.flushId
                  : "versionId" in command
                    ? command.versionId
                    : "copyId" in command
                      ? command.copyId
                      : "appId" in command
                        ? command.appId
                        : undefined,
        }).pipe(Effect.andThen(route(command))),
      ),
    );

    // Не в raceFirst: ошибка или зависание отправки логов не должны рвать
    // соединение с командами.
    yield* Effect.forkScoped(shipLogs);

    /**
     * Первый принятый отчёт значит, что оркестратор принял `agent.connect`.
     * Строку «Connected to orchestrator» ждёт deploy/worker/install.sh; снимок
     * загрузки уходит раз в STATS_INTERVAL, так что она появляется в первые секунды.
     */
    let confirmed = false;
    /** Не дошедший итоговый отчёт возвращается в `carry`. */
    const sendNext = Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const report = carry.shift() ?? (yield* restore(Queue.take(outbox)));
        yield* restore(client["agent.report"](report)).pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) || !isTerminal(report)
              ? Effect.void
              : Effect.sync(() => carry.unshift(report)),
          ),
        );
        if (!confirmed) {
          confirmed = true;
          yield* Effect.logInfo("Connected to orchestrator", {
            workerId: config.workerId,
          });
        }
      }),
    );

    yield* Effect.raceFirst(commands, Effect.forever(sendNext));
  }).pipe(Effect.ensuring(placer.interruptShared()), Effect.scoped);

  let delay = RECONNECT_MIN;
  while (true) {
    const startedAt = yield* Clock.currentTimeMillis;
    const exit = yield* Effect.exit(connection);
    const lived = Duration.millis((yield* Clock.currentTimeMillis) - startedAt);
    if (Duration.isGreaterThanOrEqualTo(lived, HEALTHY_CONNECTION))
      delay = RECONNECT_MIN;
    if (isUnauthorized(exit)) {
      delay = RECONNECT_MAX;
      yield* Effect.logError("Worker token rejected by orchestrator");
    } else if (Exit.isSuccess(exit))
      yield* Effect.logWarning(
        "Orchestrator ended the command stream (another agent with this WORKER_ID connected?)",
        { retryIn: Duration.format(delay) },
      );
    else
      yield* Effect.logWarning("Orchestrator connection lost", {
        retryIn: Duration.format(delay),
        cause: Cause.pretty(exit.cause),
      });
    yield* Effect.sleep(delay);
    delay = nextDelay(delay);
  }
});

export const layer: Layer.Layer<
  never,
  never,
  | AgentConfig
  | SessionSupervisor
  | Installer
  | SharedLibraryOps
  | OwnGamePlacer
  | ProfileCommitter
  | WorkerMonitor
  | TunnelClient
  | LogSink
> = Layer.effectDiscard(run.pipe(Effect.forkScoped));
