// OrchestratorLink: исходящее WebSocket-соединение агента с оркестратором
// (`agent.connect` + `agent.report`, NDJSON, Bearer WORKER_TOKEN — токен
// этого сервера, задача 4). Команды сессий передаёт SessionSupervisor,
// команды установки и удаления игр — Installer; их отчёты и снимки загрузки
// WorkerMonitor отправляет по одному, по порядку (каждого источника); на
// время соединения через него идут `agent.profileCommit` (ProfileCommitter).
// `OpenTunnel` (канал тоннеля стрима) уходит TunnelClient в фоне: поток команд
// он не держит, а каналы переживают переподключение к оркестратору.
// `agent.connect` несёт железо и версии воркера (WorkerMonitor).
// Обрыв, отказ в отчёте (AgentNotConnected), чужой токен (AgentUnauthorized —
// WORKER_TOKEN отозван или не принадлежит WORKER_ID) или замена соединения
// более новым — переподключение с паузой 1 → 30 с.
import {
  type AgentCommand,
  type AgentConnect,
  type AgentReport,
  AgentRpcs,
  LOG_BATCH_MAX_LINES,
  LOGS_CAPABILITY,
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
import { ProfileCommitter } from "./profile/ProfileCommitter";
import { SessionSupervisor } from "./SessionSupervisor";
import { TunnelClient } from "./TunnelClient";
import { WorkerMonitor } from "./WorkerMonitor";

export const RECONNECT_MIN = Duration.seconds(1);
export const RECONNECT_MAX = Duration.seconds(30);
/** Соединение прожило столько — пауза перед следующим снова с RECONNECT_MIN. */
export const HEALTHY_CONNECTION = Duration.seconds(60);

/**
 * Итоговые отчёты: их не заменяет снимок `running`/`installs` при
 * переподключении (итог удаления игры — тем более: его нет ни в каком снимке).
 */
export const isTerminal = (report: AgentReport) =>
  report._tag === "Stopped" ||
  report._tag === "Failed" ||
  report._tag === "InstallFinished" ||
  report._tag === "InstallFailed" ||
  report._tag === "GameDeleted" ||
  report._tag === "GameDeleteFailed";

/** Следующая пауза: удвоение до RECONNECT_MAX. */
export const nextDelay = (delay: Duration.Duration) =>
  Duration.min(Duration.times(delay, 2), RECONNECT_MAX);

/**
 * `exit` — отказ `connection`, и среди его ошибок есть `AgentUnauthorized`
 * (чужой или отозванный `WORKER_TOKEN`, спека §3): своя причина, не сетевая —
 * быстрый повтор не поможет, в отличие от обрыва связи.
 */
export const isUnauthorized = (exit: Exit.Exit<unknown, unknown>): boolean =>
  Exit.isFailure(exit) &&
  Option.exists(
    Cause.findErrorOption(exit.cause),
    (error) =>
      (error as { readonly _tag?: unknown })._tag === "AgentUnauthorized",
  );

/**
 * Старый оркестратор не знает RPC `agent.logs` — его `RpcServer` падает
 * дефектом с этим текстом (неизвестный тег запроса), а не типизированной
 * ошибкой `AgentNotConnected`: отличить «агент логи не умеет слать» от
 * «отвалилась связь» можно только по тексту причины.
 */
export const isUnknownRpc = (cause: Cause.Cause<unknown>): boolean =>
  Cause.pretty(cause).includes("Unknown request tag");

export const run = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const supervisor = yield* SessionSupervisor;
  const installer = yield* Installer;
  const committer = yield* ProfileCommitter;
  const monitor = yield* WorkerMonitor;
  const tunnels = yield* TunnelClient;
  const sink = yield* LogSink;
  /**
   * Каналы тоннелей — в scope слоя, а не соединения: WebSocket стрима живёт
   * всю игру и не должен рваться из-за переподключения команд.
   */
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
   * Итоговые отчёты, не дошедшие до оркестратора: уходят первыми на следующем
   * соединении. Прочие отчёты без связи теряют смысл — их заменяет `running`.
   */
  const carry: Array<AgentReport> = [];

  /**
   * Отчёты сессий, установок и снимки загрузки в одной очереди (порядок внутри
   * источника сохраняется); перекачка идёт всё время жизни агента, и со связью,
   * и без.
   */
  const outbox = yield* Queue.unbounded<AgentReport>();
  for (const source of [supervisor.reports, installer.reports, monitor.reports])
    yield* Queue.take(source).pipe(
      Effect.flatMap((report) => Queue.offer(outbox, report)),
      Effect.forever,
      Effect.forkChild,
    );

  const connection = Effect.gen(function* () {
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
    const payload: AgentConnect = {
      // Тот же токен сервера, что на апгрейде `GET /agent` — оркестратор
      // сверяет, что он принадлежит именно `workerId` (AgentUnauthorized).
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
      capabilities: [LOGS_CAPABILITY],
    };
    yield* Effect.logInfo("Connecting to orchestrator", {
      url: config.orchestratorUrl,
      running: payload.running.length,
      roles: payload.roles,
      installs: payload.installs,
    });

    /**
     * Отправка логов (`agent.logs`) — отдельный RPC от отчётов (спека:
     * пачки строк не должны стоять в одной очереди с отчётами и задерживать
     * их). `sendLock` не даёт фоновому циклу `shipLogs` и команде `FlushLogs`
     * слать пачки одновременно — иначе они могли бы перемешаться на одном
     * WebSocket, и последняя пачка с `flushed` перестала бы быть последней.
     */
    const sendLock = yield* Semaphore.make(1);
    /** Старый оркестратор не умеет `agent.logs` — отправка выключена до переподключения. */
    let logsDisabled = false;

    /**
     * `"disabled"` — оркестратор не знает `agent.logs` (отправка выключена
     * этим самым вызовом, предупреждение надо залогировать один раз);
     * `"skip"` — отправка уже была выключена раньше, этот вызов ничего не
     * брал из `sink` и не слал (чтобы не терять строки без предупреждения
     * на каждом тике); `"retry"` — отказ не по причине незнакомого RPC,
     * строки возвращены в `sink`, стоит подождать перед следующей попыткой.
     */
    type SendOutcome = "ok" | "disabled" | "retry" | "skip";

    /**
     * Взять из `sink` очередную пачку (не больше `max`) и отправить одним
     * RPC-вызовом. Взятие, вызов и, при отказе, возврат строк в `sink` —
     * одна непрерываемая операция: `Effect.exit(...).pipe(Effect.flatMap(...))`
     * (как было раньше) не гарантирует, что `putBack` выполнится при
     * прерывании (обрыв соединения, пока `agent.logs` висит без ответа) —
     * continuation после `flatMap` сам является точкой, которую можно
     * прервать, и может не запуститься вовсе, унеся пачку безвозвратно
     * (ревью round 1, finding #1). `sink.take()` — первая синхронная
     * инструкция внутри маски, без зазора перед ней, где взятые строки уже
     * нельзя потерять. Прерываемый — только сам RPC-вызов (`restore`),
     * иначе переподключение ждало бы ответа оркестратора до 5 с.
     *
     * Пустую пачку не шлём вовсе — кроме самого последнего вызова
     * `FlushLogs` (`flushId` задан и строк больше не осталось): туда нужно
     * доставить метку `flushed`, даже если новых строк с прошлой пачки нет.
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
                  sink.putBack(lines);
                  return { outcome: "retry" as SendOutcome, wasLast };
                },
                onSuccess: () => ({ outcome: "ok" as SendOutcome, wasLast }),
              }),
            );
          }),
        );
      });

    /** Один тик: пачка не больше `LOG_BATCH_MAX_LINES`. */
    const shipTick = takeAndSend(LOG_BATCH_MAX_LINES).pipe(sendLock.withPermit);

    /**
     * Раз в 1 с или сразу же, если накопилась целая пачка. Предупреждение о
     * выключении — только на самом переходе (outcome `"disabled"`, не
     * `"skip"`), иначе оно бы повторялось на каждом тике. Ошибки тика
     * поглощаются (не только трезво обработанные в `takeAndSend`, но и
     * любой неожиданный дефект) — доставка логов не должна прерывать
     * соединение.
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

    /** `FlushLogs`: досылает всё накопленное, последняя (возможно пустая) пачка — с `flushed`. */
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
        case "SetStreamAccess":
          // TODO(задача со стороны агента): применить таблицу токенов к
          // Selkies (`POST /api/tokens`) и отчитаться `StreamAccessApplied`/
          // `StreamAccessFailed`. Пока только лог — ветка нужна, чтобы
          // `default` ниже не терял исчерпанность `SessionCommand`.
          return Effect.logWarning(
            "SetStreamAccess received, agent side not implemented yet",
            { sessionId: command.sessionId, version: command.version },
          );
        default:
          return supervisor.handle(command);
      }
    };
    const commands = client["agent.connect"](payload).pipe(
      Stream.runForEach((command) =>
        // Тоннелей — десяток на загрузку плеера: в обычном логе это шум.
        (command._tag === "OpenTunnel" ? Effect.logDebug : Effect.logInfo)(
          "Command received",
          {
            command: command._tag,
            id:
              "sessionId" in command
                ? command.sessionId
                : "jobId" in command
                  ? command.jobId
                  : "flushId" in command
                    ? command.flushId
                    : command.appId,
          },
        ).pipe(Effect.andThen(route(command))),
      ),
    );

    // Доставка логов живёт весь скоуп соединения, но не входит в raceFirst —
    // ошибка или зависание отправки не должно рвать соединение с командами.
    yield* Effect.forkScoped(shipLogs);

    /**
     * Первый принятый отчёт соединения — признак, что оркестратор принял
     * `agent.connect` (без него `agent.report` отклоняется): строка
     * «Connected to orchestrator» в логе, её ждёт deploy/worker/install.sh.
     * Снимок загрузки уходит раз в STATS_INTERVAL, так что строка появляется
     * в первые секунды.
     */
    let confirmed = false;
    /** Один отчёт; не дошедший итоговый возвращается в `carry`. */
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
  }).pipe(Effect.scoped);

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

/** Фоновое соединение с оркестратором на всё время жизни слоя. */
export const layer: Layer.Layer<
  never,
  never,
  | AgentConfig
  | SessionSupervisor
  | Installer
  | ProfileCommitter
  | WorkerMonitor
  | TunnelClient
  | LogSink
> = Layer.effectDiscard(run.pipe(Effect.forkScoped));
