import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentCommand,
  type AgentConnect,
  type AgentLogBatch,
  AgentNotConnected,
  type AgentReport,
  AgentRpcs,
  AgentUnauthorized,
  LOG_BATCH_MAX_LINES,
  FORGET_PROFILE_CAPABILITY,
  LOGS_CAPABILITY,
  type LogLine,
  OWN_GAMES_CAPABILITY,
  type ProfileCommit,
  STREAM_ACCESS_CAPABILITY,
  type WorkerHardware,
  type WorkerStats,
  type WorkerVersions,
  WINDOWS_CAPABILITY,
} from "@cg/rpc";
import { BunHttpServer } from "@effect/platform-bun";
import {
  type Cause,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  ManagedRuntime,
  Option,
  Queue,
  Redacted,
  References,
  Stream,
} from "effect";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { AgentConfig, type AgentConfigValues } from "../src/config";
import { Installer, type InstallerShape } from "../src/Installer";
import { LogSink, type LogSinkShape } from "../src/logs/LogSink";
import * as OrchestratorLink from "../src/OrchestratorLink";
import {
  OwnGamePlacer,
  type OwnGamePlacerShape,
} from "../src/ownGames/OwnGamePlacer";
import { ProfileCommitter } from "../src/profile/ProfileCommitter";
import {
  SessionSupervisor,
  type SessionSupervisorShape,
} from "../src/SessionSupervisor";
import { SHARED_MARKER } from "../src/SharedLibrary";
import {
  SharedLibraryOps,
  type SharedLibraryOpsShape,
} from "../src/SharedLibraryOps";
import { TunnelClient, type TunnelClientShape } from "../src/TunnelClient";
import { WorkerMonitor, type WorkerMonitorShape } from "../src/WorkerMonitor";
import { testConfig } from "./fakes";

const token = `cgw_${"a".repeat(43)}`;

/** Фейковый оркестратор: журнал подключений и отчётов, очереди команд. */
const server = {
  authorizations: [] as Array<string | undefined>,
  connects: [] as Array<AgentConnect>,
  streams: [] as Array<Queue.Queue<AgentCommand, Cause.Done>>,
  reports: [] as Array<AgentReport>,
  /** Сколько следующих отчётов отклонить с AgentNotConnected. */
  rejectReports: 0,
  commits: [] as Array<ProfileCommit>,
  logs: [] as Array<AgentLogBatch>,
  /** Сколько следующих пачек `agent.logs` отклонить с AgentNotConnected. */
  rejectLogs: 0,
  /** Сколько следующих вызовов `agent.logs` повесить навечно (никогда не отвечать) — тест прерывания в полёте. */
  hangLogs: 0,
  /** Сколько раз пришёл вызов `agent.logs` (считается до решения — отказ/зависание/успех). */
  logsAttempts: 0,
  /**
   * Номер зарегистрированного соединения (0 — нет): как у AgentHub, коммит без
   * регистрации — AgentNotConnected.
   */
  registered: 0,
  /** Номер последнего `agent.connect`. */
  generation: 0,
  /** Задержка регистрации после прихода `agent.connect`, мс. */
  registerDelayMs: 0,
  /** Сколько коммитов отклонено с AgentNotConnected. */
  commitRejections: 0,
};

const Handlers = AgentRpcs.toLayer(
  Effect.succeed(
    AgentRpcs.of({
      "agent.connect": (payload) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const queue = yield* Queue.unbounded<AgentCommand, Cause.Done>();
            server.connects.push(payload);
            server.streams.push(queue);
            const generation = ++server.generation;
            yield* Effect.sleep(server.registerDelayMs);
            server.registered = generation;
            // Поток старого соединения может закончиться позже нового connect.
            return Stream.fromQueue(queue).pipe(
              Stream.ensuring(
                Effect.sync(() => {
                  if (server.registered === generation) server.registered = 0;
                }),
              ),
            );
          }),
        ),
      "agent.report": (report) =>
        Effect.suspend(() => {
          if (server.rejectReports > 0) {
            server.rejectReports--;
            return Effect.fail(new AgentNotConnected());
          }
          server.reports.push(report);
          return Effect.void;
        }),
      "agent.profileCommit": (payload) =>
        Effect.suspend(() => {
          if (server.registered === 0) {
            server.commitRejections++;
            return Effect.fail(new AgentNotConnected());
          }
          server.commits.push(payload);
          return Effect.succeed({ accepted: payload.baseVersion === 4 });
        }),
      "agent.logs": (batch) =>
        Effect.suspend(() => {
          server.logsAttempts++;
          if (server.hangLogs > 0) {
            server.hangLogs--;
            // Никогда не отвечает — имитирует связь, которая обрывается
            // прямо во время этого RPC-вызова (прерывание в полёте).
            return Effect.never;
          }
          if (server.rejectLogs > 0) {
            server.rejectLogs--;
            return Effect.fail(new AgentNotConnected());
          }
          server.logs.push(batch);
          return Effect.void;
        }),
    }),
  ),
);

const Protocol = Layer.effect(
  RpcServer.Protocol,
  Effect.gen(function* () {
    const { protocol, httpEffect } =
      yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
    const router = yield* HttpRouter.HttpRouter;
    yield* router.add(
      "GET",
      "/agent",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        server.authorizations.push(request.headers.authorization);
        if (request.headers.authorization !== `Bearer ${token}`)
          return HttpServerResponse.text("Unauthorized", { status: 401 });
        return yield* httpEffect;
      }),
    );
    return protocol;
  }),
);

const TestServer = HttpRouter.serve(
  RpcServer.layer(AgentRpcs).pipe(
    Layer.provide(Protocol),
    Layer.provide(Handlers),
    Layer.provide(RpcSerialization.layerNdjson),
  ),
  { disableLogger: true, disableListenLog: true },
).pipe(
  Layer.provideMerge(BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 })),
);

let runtime: ManagedRuntime.ManagedRuntime<HttpServer.HttpServer, unknown>;
let port: number;

beforeAll(async () => {
  runtime = ManagedRuntime.make(TestServer);
  const address = await runtime.runPromise(
    HttpServer.HttpServer.useSync((s) => s.address),
  );
  if (!("port" in address)) throw new Error("expected a TCP address");
  port = address.port;
});
afterAll(() => runtime.dispose());

/** `patch` переопределяет поля (например, `orchestratorUrl` на другой тестовый сервер). */
const config = (patch: Partial<AgentConfigValues> = {}): AgentConfigValues =>
  testConfig({
    orchestratorUrl: `ws://127.0.0.1:${port}/agent`,
    workerToken: Redacted.make(token),
    slots: 1,
    sessionImage: "cg-session:test",
    gbmAllocatorPath: Option.none(),
    roles: ["worker", "gamestore"],
    ...patch,
  });

const hardware: WorkerHardware = {
  cpuModel: "AMD Ryzen 5 2600X Six-Core Processor",
  cpuCores: 6,
  cpuThreads: 12,
  memoryBytes: 32 * 2 ** 30,
  gpus: [
    { name: "NVIDIA GeForce GTX 1650 SUPER", memoryBytes: 4096 * 2 ** 20 },
  ],
  disks: [
    {
      name: "nvme0n1",
      kind: "nvme",
      sizeBytes: 250 * 10 ** 9,
      raidLevel: null,
      members: [],
    },
  ],
};

const versions: WorkerVersions = {
  agentCommit: "abc1234",
  sessionImage: "cg-session:test",
  driver: "550.163.01",
  steamClientBuiltAt: null,
};

const stats: WorkerStats = {
  cpuPercent: 12,
  memory: { totalBytes: 100, usedBytes: 40, cacheBytes: 30 },
  gpus: [
    {
      utilPercent: 5,
      encoderPercent: null,
      temperatureC: 40,
      memoryUsedBytes: 4,
      memoryTotalBytes: 4096,
    },
  ],
  filesystems: [
    {
      purposes: ["scratch", "steamClient"],
      totalBytes: 10,
      usedBytes: 4,
      freeBytes: 6,
    },
  ],
  uptimeSeconds: 1234,
};

/** Фейковый WorkerMonitor: снимки железа/версий и очередь отчётов `WorkerStats`. */
const fakeMonitor = (
  reports: Queue.Queue<AgentReport>,
): WorkerMonitorShape => ({
  snapshot: Effect.succeed({ hardware, versions }),
  reports,
});

const waitUntil = (condition: () => boolean, ms = 5000) =>
  Effect.promise(async () => {
    const deadline = Date.now() + ms;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("condition not met in time");
      await Bun.sleep(10);
    }
  });

/** Фейковые операции общей библиотеки: по умолчанию ничего не делают. */
const fakeOps = (patch: Partial<SharedLibraryOpsShape> = {}) =>
  Effect.gen(function* () {
    const reports = yield* Queue.unbounded<AgentReport>();
    const ops: SharedLibraryOpsShape = {
      deleteVersion: () => Effect.void,
      sweep: () => Effect.void,
      reports,
      ...patch,
    };
    return ops;
  });

/** Фейковая раскладка пакетов «Из ящика»: пишет команды в `commands`. */
const fakePlacer = (commands: Array<AgentCommand> = []) =>
  Effect.gen(function* () {
    const reports = yield* Queue.unbounded<AgentReport>();
    const placer: OwnGamePlacerShape = {
      place: (command) => Effect.sync(() => void commands.push(command)),
      grant: (copyId) =>
        Effect.sync(
          () => void commands.push({ _tag: "GrantOwnGameSpace", copyId }),
        ),
      remove: (command) => Effect.sync(() => void commands.push(command)),
      interruptShared: () => Effect.void,
      reports,
    };
    return placer;
  });

/**
 * Минимальный `OrchestratorLink` для тестов логов: сессии и установки не
 * участвуют, нужны только соединение (с `server`, если `configPatch` не
 * переопределяет адрес) и данный `sink`. Строится в скоупе вызывающего теста
 * (сам тест оборачивается `Effect.scoped`) — слой живёт до конца теста.
 */
const buildWithSink = (
  sink: LogSinkShape,
  configPatch: Partial<AgentConfigValues> = {},
  shared?: SharedLibraryOpsShape,
  ownGames?: OwnGamePlacerShape,
) =>
  Effect.gen(function* () {
    const ops = shared ?? (yield* fakeOps());
    const placer = ownGames ?? (yield* fakePlacer());
    const sessionReports = yield* Queue.unbounded<AgentReport>();
    const installReports = yield* Queue.unbounded<AgentReport>();
    const monitorReports = yield* Queue.unbounded<AgentReport>();
    const supervisor: SessionSupervisorShape = {
      handle: () => Effect.void,
      snapshot: Effect.succeed([]),
      reports: sessionReports,
      hasStream: () => false,
    };
    const installer: InstallerShape = {
      install: () => Effect.void,
      cancel: () => Effect.void,
      deleteGame: () => Effect.void,
      running: () => [],
      publish: () => Effect.void,
      reports: installReports,
    };
    yield* Layer.build(
      OrchestratorLink.layer.pipe(
        Layer.provide(Layer.succeed(SessionSupervisor, supervisor)),
        Layer.provide(Layer.succeed(TunnelClient, { open: () => Effect.void })),
        Layer.provide(Layer.succeed(Installer, installer)),
        Layer.provide(Layer.succeed(SharedLibraryOps, ops)),
        Layer.provide(Layer.succeed(OwnGamePlacer, placer)),
        Layer.provide(
          Layer.succeed(WorkerMonitor, fakeMonitor(monitorReports)),
        ),
        Layer.provide(ProfileCommitter.layer),
        Layer.provide(Layer.succeed(LogSink, sink)),
        Layer.provide(Layer.succeed(AgentConfig, config(configPatch))),
      ),
    );
    return { monitorReports };
  });

describe("OrchestratorLink", () => {
  it("install results survive a reconnect like session results", () => {
    const report = (tag: AgentReport["_tag"]) =>
      OrchestratorLink.isTerminal({ _tag: tag } as AgentReport);
    expect(report("InstallFinished")).toBe(true);
    expect(report("InstallFailed")).toBe(true);
    // Итог удаления игры: без него оркестратор ждал бы его вечно.
    expect(report("GameDeleted")).toBe(true);
    expect(report("GameDeleteFailed")).toBe(true);
    // Без итога удаления версия навсегда осталась бы в «удаляется».
    expect(report("SharedVersionDeleted")).toBe(true);
    expect(report("SharedVersionDeleteFailed")).toBe(true);
    // Итог раскладки и удаления пакета «Из ящика»; запрос места — нет:
    // повторная команда после переподключения спросит заново.
    expect(report("OwnGamePlaced")).toBe(true);
    expect(report("OwnGamePlaceFailed")).toBe(true);
    expect(report("OwnGameRemoved")).toBe(true);
    expect(report("OwnGameRemoveFailed")).toBe(true);
    expect(report("OwnGameNeedsSpace")).toBe(false);
    // Ответ сверки старого соединения устарел: после connect придёт новая.
    expect(report("SharedLibrarySwept")).toBe(false);
    expect(report("WorkerStats")).toBe(false);
    expect(report("Stopped")).toBe(true);
    expect(report("Failed")).toBe(true);
    expect(report("InstallProgress")).toBe(false);
    expect(report("Heartbeat")).toBe(false);
  });

  it("isUnauthorized finds AgentUnauthorized among the connection's failures", () => {
    expect(
      OrchestratorLink.isUnauthorized(Exit.fail(new AgentUnauthorized())),
    ).toBe(true);
    expect(
      OrchestratorLink.isUnauthorized(Exit.fail(new AgentNotConnected())),
    ).toBe(false);
    expect(OrchestratorLink.isUnauthorized(Exit.succeed(undefined))).toBe(
      false,
    );
  });

  it(
    "connects with bearer and snapshot, routes commands, sends reports in order, commits profiles, reconnects",
    () =>
      Effect.gen(function* () {
        const committer = yield* ProfileCommitter;
        // Коммит до соединения ждёт его.
        const early = yield* Effect.forkChild(
          committer.commit({
            userId: "u1",
            baseVersion: 4,
            objectKey: "profiles/u1/a.cgp",
            sizeBytes: 10,
            steamLoginSeeded: false,
          }),
        );
        const handled: Array<AgentCommand> = [];
        const reports = yield* Queue.unbounded<AgentReport>();
        const supervisor: SessionSupervisorShape = {
          handle: (command) => Effect.sync(() => void handled.push(command)),
          snapshot: Effect.succeed([
            {
              sessionId: "s0",
              slot: 0,
              streamUrl: "http://cg-session-s0:8080",
              gameRunning: true,
            },
          ]),
          reports,
          hasStream: () => true,
        };
        /** Тоннели: `open` не кончается (WebSocket стрима живёт всю игру). */
        const tunnelsOpened: Array<string> = [];
        const tunnels: TunnelClientShape = {
          open: (command) =>
            Effect.sync(() => void tunnelsOpened.push(command.tunnelId)).pipe(
              Effect.andThen(Effect.never),
            ),
        };
        const installed: Array<AgentCommand> = [];
        const installReports = yield* Queue.unbounded<AgentReport>();
        const installer: InstallerShape = {
          install: (command) => Effect.sync(() => void installed.push(command)),
          cancel: (jobId) =>
            Effect.sync(
              () => void installed.push({ _tag: "CancelInstall", jobId }),
            ),
          deleteGame: (appId) =>
            Effect.sync(
              () => void installed.push({ _tag: "DeleteGame", appId }),
            ),
          running: () => ["j0"],
          publish: (jobId) =>
            Effect.sync(
              () => void installed.push({ _tag: "PublishInstall", jobId }),
            ),
          reports: installReports,
        };
        const monitorReports = yield* Queue.unbounded<AgentReport>();
        const placed: Array<AgentCommand> = [];
        const placer = yield* fakePlacer(placed);
        yield* Layer.build(
          OrchestratorLink.layer.pipe(
            Layer.provide(Layer.succeed(SessionSupervisor, supervisor)),
            Layer.provide(Layer.succeed(TunnelClient, tunnels)),
            Layer.provide(Layer.succeed(Installer, installer)),
            Layer.provide(Layer.succeed(SharedLibraryOps, yield* fakeOps())),
            Layer.provide(Layer.succeed(OwnGamePlacer, placer)),
            Layer.provide(
              Layer.succeed(WorkerMonitor, fakeMonitor(monitorReports)),
            ),
            Layer.provide(Layer.succeed(ProfileCommitter, committer)),
            Layer.provide(Layer.succeed(LogSink, LogSink.make())),
            Layer.provide(Layer.succeed(AgentConfig, config())),
          ),
        );

        yield* waitUntil(() => server.connects.length === 1);
        expect(server.authorizations.at(-1)).toBe(`Bearer ${token}`);
        // Токен в agent.connect — тот же, что на апгрейде.
        expect(Redacted.value(server.connects[0]!.token)).toBe(token);
        expect(server.connects[0]).toEqual({
          token: expect.anything(),
          workerId: "w1",
          publicIp: "203.0.113.7",
          slots: 1,
          udpPortBase: 59000,
          running: [
            {
              sessionId: "s0",
              slot: 0,
              streamUrl: "http://cg-session-s0:8080",
              gameRunning: true,
            },
          ],
          // Роли — из ROLES, установки — живые задачи установщика.
          roles: ["worker", "gamestore"],
          installs: ["j0"],
          // Снимок железа и версий воркера — для админки.
          hardware,
          versions,
          capabilities: [
            LOGS_CAPABILITY,
            STREAM_ACCESS_CAPABILITY,
            OWN_GAMES_CAPABILITY,
            WINDOWS_CAPABILITY,
            FORGET_PROFILE_CAPABILITY,
          ],
        });
        // Без SHARED_LIBRARY_DIR поля нет вовсе: старый оркестратор его не знает.
        expect("sharedLibrary" in server.connects[0]!).toBe(false);

        expect(yield* Fiber.join(early)).toBe(true);
        expect(
          yield* committer.commit({
            userId: "u1",
            baseVersion: 3,
            objectKey: "profiles/u1/b.cgp",
            sizeBytes: 11,
            steamLoginSeeded: false,
          }),
        ).toBe(false);
        expect(server.commits.map((c) => c.objectKey)).toEqual([
          "profiles/u1/a.cgp",
          "profiles/u1/b.cgp",
        ]);

        const start: AgentCommand = {
          _tag: "StartSession",
          sessionId: "s1",
          userId: "u1",
          appId: 1,
          slot: 0,
          udpPort: 59000,
          profile: null,
          steamLogin: null,
        };
        yield* Queue.offer(server.streams[0]!, start);
        yield* waitUntil(() => handled.length === 1);
        expect(handled).toEqual([start]);

        // `OpenTunnel` — TunnelClient в фоне: незакончившийся тоннель не
        // держит следующие команды.
        const stop: AgentCommand = { _tag: "StopSession", sessionId: "s1" };
        yield* Queue.offerAll(server.streams[0]!, [
          { _tag: "OpenTunnel", tunnelId: "t1", sessionId: "s1" },
          stop,
        ]);
        yield* waitUntil(() => handled.length === 2);
        expect(tunnelsOpened).toEqual(["t1"]);
        expect(handled).toEqual([start, stop]);

        // Команды установки — установщику, не супервизору сессий.
        const installGame: AgentCommand = {
          _tag: "InstallGame",
          jobId: "j1",
          appId: 736260,
          userId: "u1",
          profile: null,
          steamLogin: null,
          steamLoginTimeoutSeconds: 90,
        };
        yield* Queue.offerAll(server.streams[0]!, [
          installGame,
          { _tag: "CancelInstall", jobId: "j1" },
          { _tag: "DeleteGame", appId: 2379780 },
          { _tag: "PublishInstall", jobId: "j1" },
        ]);
        yield* waitUntil(() => installed.length === 4);
        expect(installed).toEqual([
          installGame,
          { _tag: "CancelInstall", jobId: "j1" },
          { _tag: "DeleteGame", appId: 2379780 },
          { _tag: "PublishInstall", jobId: "j1" },
        ]);
        expect(handled).toEqual([start, stop]);

        yield* Queue.offerAll(reports, [
          { _tag: "StreamReady", sessionId: "s1", streamUrl: "u" },
          { _tag: "GameState", sessionId: "s1", running: true },
          { _tag: "Heartbeat", sessionIds: ["s1"] },
        ]);
        yield* waitUntil(() => server.reports.length === 3);
        expect(server.reports.map((r) => r._tag)).toEqual([
          "StreamReady",
          "GameState",
          "Heartbeat",
        ]);
        // Отчёты установщика идут тем же порядком, что и в его очереди.
        yield* Queue.offerAll(installReports, [
          {
            _tag: "InstallProgress",
            jobId: "j1",
            bytesDownloaded: 1,
            bytesTotal: 2,
          },
          { _tag: "InstallFailed", jobId: "j1", reason: "Установка отменена" },
        ]);
        yield* waitUntil(() => server.reports.length === 5);
        expect(server.reports.slice(3).map((r) => r._tag)).toEqual([
          "InstallProgress",
          "InstallFailed",
        ]);
        server.reports.splice(3);

        // Пакеты «Из ящика» — раскладчику; его отчёты уходят оркестратору.
        const placeOwn: AgentCommand = {
          _tag: "PlaceOwnGame",
          copyId: "c1",
          slug: "soh",
          version: "1",
          url: Redacted.make("http://s3.local/pkg?X-Amz-Signature=x"),
          sizeBytes: 10,
          sha256: "0".repeat(64),
          format: "tar.gz",
          command: "",
          target: "shared",
        };
        const removeOwn: AgentCommand = {
          _tag: "RemoveOwnGame",
          copyId: "c1",
          slug: "soh",
          version: "1",
          target: "shared",
        };
        yield* Queue.offerAll(server.streams[0]!, [
          placeOwn,
          { _tag: "GrantOwnGameSpace", copyId: "c1" },
          removeOwn,
        ]);
        yield* waitUntil(() => placed.length === 3);
        expect(placed).toEqual([
          placeOwn,
          { _tag: "GrantOwnGameSpace", copyId: "c1" },
          removeOwn,
        ]);
        yield* Queue.offerAll(placer.reports, [
          { _tag: "OwnGameNeedsSpace", copyId: "c1", sizeBytes: 5 },
          { _tag: "OwnGamePlaced", copyId: "c1" },
        ]);
        yield* waitUntil(() => server.reports.length === 5);
        expect(server.reports.slice(3).map((r) => r._tag)).toEqual([
          "OwnGameNeedsSpace",
          "OwnGamePlaced",
        ]);
        server.reports.splice(3);

        // Снимок загрузки — третий источник отчётов.
        yield* Queue.offer(monitorReports, { _tag: "WorkerStats", stats });
        yield* waitUntil(() => server.reports.length === 4);
        expect(server.reports[3]).toEqual({ _tag: "WorkerStats", stats });
        server.reports.splice(3);

        // Оркестратор отклонил итоговый отчёт: переподключение, отчёт уходит первым.
        server.rejectReports = 1;
        yield* Queue.offer(reports, {
          _tag: "Stopped",
          sessionId: "s1",
          cloudSynced: true,
          profileSaved: false,
        });
        yield* waitUntil(() => server.connects.length === 2);
        yield* waitUntil(() => server.reports.length === 4);
        expect(server.reports[3]).toEqual({
          _tag: "Stopped",
          sessionId: "s1",
          cloudSynced: true,
          profileSaved: false,
        });

        // Поток команд завершился сам (вытеснен) — тоже переподключение. Коммит,
        // начатый между соединениями, уходит по новому сокету раньше, чем
        // оркестратор зарегистрировал агента (AgentNotConnected), — и повторяется.
        server.registerDelayMs = 300;
        server.commitRejections = 0;
        yield* Queue.end(server.streams[1]!);
        yield* waitUntil(() => server.registered === 0);
        // Клиент уже закрыл старое соединение (переподключение — не раньше 1 с).
        yield* Effect.promise(() => Bun.sleep(200));
        const during = yield* Effect.forkChild(
          committer.commit({
            userId: "u1",
            baseVersion: 4,
            objectKey: "profiles/u1/c.cgp",
            sizeBytes: 12,
            steamLoginSeeded: false,
          }),
        );
        yield* waitUntil(() => server.connects.length === 3);
        expect(yield* Fiber.join(during)).toBe(true);
        expect(server.commitRejections).toBeGreaterThan(0);
        expect(server.commits.map((c) => c.objectKey)).toEqual([
          "profiles/u1/a.cgp",
          "profiles/u1/b.cgp",
          "profiles/u1/c.cgp",
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(ProfileCommitter.layer),
        Effect.provideService(References.MinimumLogLevel, "None"),
        Effect.runPromise,
      ),
    15_000,
  );

  it("command log never contains the Steam token or account name", () => {
    const secretToken = "SECRET-TOKEN";
    const secretAccount = "s3cr3t-account-name";
    const logged: Array<unknown> = [];
    const capture = Logger.make(({ message }) => {
      logged.push(message);
    });
    return Effect.gen(function* () {
      const reports = yield* Queue.unbounded<AgentReport>();
      const supervisor: SessionSupervisorShape = {
        handle: () => Effect.void,
        snapshot: Effect.succeed([]),
        reports,
        hasStream: () => false,
      };
      const installed: Array<AgentCommand> = [];
      const installReports = yield* Queue.unbounded<AgentReport>();
      const installer: InstallerShape = {
        install: (command) => Effect.sync(() => void installed.push(command)),
        cancel: () => Effect.void,
        deleteGame: () => Effect.void,
        running: () => [],
        publish: () => Effect.void,
        reports: installReports,
      };
      const before = server.streams.length;
      const monitorReports = yield* Queue.unbounded<AgentReport>();
      yield* Layer.build(
        OrchestratorLink.layer.pipe(
          Layer.provide(Layer.succeed(SessionSupervisor, supervisor)),
          Layer.provide(
            Layer.succeed(TunnelClient, { open: () => Effect.void }),
          ),
          Layer.provide(Layer.succeed(Installer, installer)),
          Layer.provide(Layer.succeed(SharedLibraryOps, yield* fakeOps())),
          Layer.provide(Layer.succeed(OwnGamePlacer, yield* fakePlacer())),
          Layer.provide(
            Layer.succeed(WorkerMonitor, fakeMonitor(monitorReports)),
          ),
          Layer.provide(ProfileCommitter.layer),
          Layer.provide(Layer.succeed(LogSink, LogSink.make())),
          Layer.provide(Layer.succeed(AgentConfig, config())),
        ),
      );
      yield* waitUntil(() => server.streams.length > before);
      const installGame: AgentCommand = {
        _tag: "InstallGame",
        jobId: "secret-job",
        appId: 1,
        userId: "u1",
        profile: null,
        steamLogin: {
          accountName: Redacted.make(secretAccount),
          steamId: "1",
          refreshToken: Redacted.make(secretToken),
        },
        steamLoginTimeoutSeconds: 90,
      };
      yield* Queue.offer(server.streams.at(-1)!, installGame);
      yield* waitUntil(() => installed.length === 1);

      const text = JSON.stringify(logged);
      // Лог правда записан (иначе проверка ниже прошла бы на пустом захвате).
      expect(text).toContain("Command received");
      expect(text).not.toContain(secretToken);
      expect(text).not.toContain(secretAccount);
    }).pipe(
      Effect.scoped,
      Effect.provide(Logger.layer([capture])),
      Effect.provideService(References.MinimumLogLevel, "Info"),
      Effect.runPromise,
    );
  }, 15_000);

  it(
    "a line whose fields cannot be encoded does not block the queue",
    () =>
      Effect.gen(function* () {
        const sink = LogSink.make();
        const at = new Date(0).toISOString();
        sink.push({
          at,
          source: "agent",
          level: "Info",
          message: "poison",
          fields: { broken: undefined },
        });
        sink.push({ at, source: "agent", level: "Info", message: "healthy" });
        const before = server.logs.length;
        yield* buildWithSink(sink);
        const messages = () =>
          server.logs
            .slice(before)
            .flatMap((b) => b.lines.map((l) => l.message));
        yield* waitUntil(() => messages().includes("healthy"), 8000);
        expect(messages().filter((m) => m === "poison")).toHaveLength(1);
      }).pipe(
        Effect.scoped,
        Effect.provideService(References.MinimumLogLevel, "None"),
        Effect.runPromise,
      ),
    15_000,
  );

  it(
    "ships buffered lines to agent.logs in batches of at most LOG_BATCH_MAX_LINES",
    () =>
      Effect.gen(function* () {
        const sink = LogSink.make();
        const total = 1200;
        for (let i = 0; i < total; i++) {
          sink.push({
            at: new Date(0).toISOString(),
            source: "agent",
            level: "Info",
            message: `line ${i}`,
          });
        }
        const before = server.logs.length;
        yield* buildWithSink(sink);
        yield* waitUntil(
          () =>
            server.logs.slice(before).reduce((n, b) => n + b.lines.length, 0) >=
            total,
          8000,
        );
        const batches = server.logs.slice(before);
        for (const batch of batches)
          expect(batch.lines.length).toBeLessThanOrEqual(LOG_BATCH_MAX_LINES);
        expect(batches.reduce((n, b) => n + b.lines.length, 0)).toBe(total);
      }).pipe(
        Effect.scoped,
        Effect.provideService(References.MinimumLogLevel, "None"),
        Effect.runPromise,
      ),
    15_000,
  );

  it(
    "a batch rejected by the orchestrator is put back into the sink and resent, in order, with lines pushed during the retry window and no duplicates",
    () =>
      Effect.gen(function* () {
        const sink = LogSink.make();
        const line = (message: string): LogLine => ({
          at: new Date(0).toISOString(),
          source: "agent",
          level: "Info",
          message,
        });
        // r1..r3 — в первой (отклонённой) попытке; r4/r5 — добавляются в sink
        // уже во время 5-секундной паузы перед повтором и должны уйти следом
        // за r1..r3, в своём порядке, без дублей.
        for (const m of ["r1", "r2", "r3"]) sink.push(line(m));
        const before = server.logs.length;
        server.rejectLogs = 1;
        yield* buildWithSink(sink);
        // Первая попытка этого соединения отклонена — r1..r3 вернулись в sink.
        yield* waitUntil(() => server.rejectLogs === 0, 8000);
        for (const m of ["r4", "r5"]) sink.push(line(m));
        yield* waitUntil(
          () =>
            server.logs
              .slice(before)
              .flatMap((b) => b.lines)
              .filter((l) => l.message.startsWith("r")).length === 5,
          8000,
        );
        const matches = server.logs
          .slice(before)
          .flatMap((b) => b.lines)
          .filter((l) => l.message.startsWith("r"))
          .map((l) => l.message);
        // Порядок сохранён, дублей нет.
        expect(matches).toEqual(["r1", "r2", "r3", "r4", "r5"]);
      }).pipe(
        Effect.scoped,
        Effect.provideService(References.MinimumLogLevel, "None"),
        Effect.runPromise,
      ),
    15_000,
  );

  it(
    "FlushLogs drains the sink; the last batch (possibly empty) carries flushed",
    () =>
      Effect.gen(function* () {
        const sink = LogSink.make();
        const total = 50;
        for (let i = 0; i < total; i++) {
          sink.push({
            at: new Date(0).toISOString(),
            source: "agent",
            level: "Info",
            message: `flush ${i}`,
          });
        }
        const beforeStreams = server.streams.length;
        const beforeLogs = server.logs.length;
        yield* buildWithSink(sink);
        yield* waitUntil(() => server.streams.length > beforeStreams);
        yield* Queue.offer(server.streams.at(-1)!, {
          _tag: "FlushLogs",
          flushId: "f1",
        });
        yield* waitUntil(
          () => server.logs.slice(beforeLogs).some((b) => b.flushed === "f1"),
          8000,
        );
        const batches = server.logs.slice(beforeLogs);
        expect(batches.reduce((n, b) => n + b.lines.length, 0)).toBe(total);
        expect(batches.at(-1)!.flushed).toBe("f1");
        expect(sink.pending()).toBe(0);
      }).pipe(
        Effect.scoped,
        Effect.provideService(References.MinimumLogLevel, "None"),
        Effect.runPromise,
      ),
    15_000,
  );

  it(
    "a line held for retry after a rejected batch survives a reconnect, delivered exactly once",
    () =>
      Effect.gen(function* () {
        const sink = LogSink.make();
        sink.push({
          at: new Date(0).toISOString(),
          source: "agent",
          level: "Info",
          message: "line crossing a reconnect",
        });
        const beforeStreams = server.streams.length;
        const beforeLogs = server.logs.length;
        server.rejectLogs = 1;
        yield* buildWithSink(sink);
        yield* waitUntil(() => server.streams.length > beforeStreams);
        // Первая попытка на этом соединении отклонена оркестратором (строка
        // вернулась в sink через putBack).
        yield* waitUntil(() => server.rejectLogs === 0);
        yield* Effect.sleep(50);
        // Переподключение раньше, чем кончится 5-секундная пауза перед
        // повтором, — строка не должна потеряться.
        yield* Queue.end(server.streams.at(-1)!);
        yield* waitUntil(() => server.streams.length > beforeStreams + 1, 8000);
        yield* waitUntil(
          () =>
            server.logs
              .slice(beforeLogs)
              .some((b) =>
                b.lines.some((l) => l.message === "line crossing a reconnect"),
              ),
          8000,
        );
        const matches = server.logs
          .slice(beforeLogs)
          .flatMap((b) => b.lines)
          .filter((l) => l.message === "line crossing a reconnect");
        expect(matches).toHaveLength(1);
      }).pipe(
        Effect.scoped,
        Effect.provideService(References.MinimumLogLevel, "None"),
        Effect.runPromise,
      ),
    15_000,
  );

  it(
    "an agent.logs call interrupted mid-flight (connection torn down while it hangs) puts the lines back, not lost",
    () =>
      Effect.gen(function* () {
        const sink = LogSink.make();
        const messages = ["h1", "h2", "h3"];
        for (const message of messages) {
          sink.push({
            at: new Date(0).toISOString(),
            source: "agent",
            level: "Info",
            message,
          });
        }
        const beforeStreams = server.streams.length;
        const beforeLogs = server.logs.length;
        const beforeAttempts = server.logsAttempts;
        // Следующий вызов agent.logs никогда не ответит — строки «застрянут»
        // в полёте, пока соединение не оборвётся.
        server.hangLogs = 1;
        yield* buildWithSink(sink);
        yield* waitUntil(() => server.streams.length > beforeStreams);
        yield* waitUntil(() => server.logsAttempts > beforeAttempts);
        // Обрыв соединения прямо во время зависшего RPC-вызова: take→send
        // атомарен относительно прерывания, строки должны вернуться в
        // sink (putBack), а не потеряться.
        yield* Queue.end(server.streams.at(-1)!);
        yield* waitUntil(() => server.streams.length > beforeStreams + 1, 8000);
        yield* waitUntil(
          () =>
            server.logs
              .slice(beforeLogs)
              .flatMap((b) => b.lines)
              .filter((l) => messages.includes(l.message)).length ===
            messages.length,
          8000,
        );
        const matches = server.logs
          .slice(beforeLogs)
          .flatMap((b) => b.lines)
          .filter((l) => messages.includes(l.message))
          .map((l) => l.message);
        expect(matches).toEqual(messages);
      }).pipe(
        Effect.scoped,
        Effect.provideService(References.MinimumLogLevel, "None"),
        Effect.runPromise,
      ),
    15_000,
  );

  it(
    "маршрутизирует команды общей библиотеки, прерывает сверку и раскладку при разрыве связи",
    () =>
      Effect.gen(function* () {
        const deletes: Array<string> = [];
        const sweeps: Array<AgentCommand> = [];
        let sweepInterrupted = false;
        const ops = yield* fakeOps({
          deleteVersion: (versionId, path) =>
            Effect.sync(() => void deletes.push(`${versionId} ${path}`)),
          sweep: (keep) =>
            Effect.sync(
              () => void sweeps.push({ _tag: "SweepSharedLibrary", ...keep }),
            ).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  sweepInterrupted = true;
                }),
              ),
            ),
        });
        let placementsInterrupted = 0;
        const placer: OwnGamePlacerShape = {
          ...(yield* fakePlacer()),
          interruptShared: () =>
            Effect.sync(() => {
              placementsInterrupted++;
            }),
        };
        const before = server.streams.length;
        yield* buildWithSink(LogSink.make(), {}, ops, placer);
        yield* waitUntil(() => server.streams.length > before);
        const sweep: AgentCommand = {
          _tag: "SweepSharedLibrary",
          keepVersions: ["games/736260/12345"],
          keepRuntimes: [],
          keepStaging: ["j1"],
        };
        // Сверка идёт в фоне: удаление следом за ней не ждёт её конца.
        yield* Queue.offerAll(server.streams.at(-1)!, [
          sweep,
          {
            _tag: "DeleteSharedVersion",
            versionId: "v1",
            path: "games/42/7",
          },
        ]);
        yield* waitUntil(() => deletes.length === 1 && sweeps.length === 1);
        expect(deletes).toEqual(["v1 games/42/7"]);
        expect(sweeps).toEqual([sweep]);

        const reportsBefore = server.reports.length;
        yield* Queue.offer(ops.reports, {
          _tag: "SharedVersionDeleted",
          versionId: "v1",
        });
        yield* waitUntil(() => server.reports.length > reportsBefore);
        expect(server.reports.at(-1)).toEqual({
          _tag: "SharedVersionDeleted",
          versionId: "v1",
        });

        expect(sweepInterrupted).toBe(false);
        expect(placementsInterrupted).toBe(0);
        yield* Queue.end(server.streams.at(-1)!);
        yield* waitUntil(() => sweepInterrupted && placementsInterrupted > 0);
      }).pipe(
        Effect.scoped,
        Effect.provideService(References.MinimumLogLevel, "None"),
        Effect.runPromise,
      ),
    15_000,
  );

  it("connects with sharedLibrary ready or unavailable by the storage marker", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-link-shared-"));
    try {
      const connectWith = () =>
        Effect.gen(function* () {
          const before = server.connects.length;
          yield* buildWithSink(LogSink.make(), {
            sharedLibraryDir: Option.some(dir),
          });
          yield* waitUntil(() => server.connects.length > before);
          return server.connects.at(-1)?.sharedLibrary;
        }).pipe(
          Effect.scoped,
          Effect.provideService(References.MinimumLogLevel, "None"),
          Effect.runPromise,
        );
      expect(await connectWith()).toBe("unavailable");
      writeFileSync(join(dir, SHARED_MARKER), "");
      expect(await connectWith()).toBe("ready");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it(
    "FlushLogs while sending is disabled (old orchestrator) sends nothing",
    () =>
      Effect.gen(function* () {
        const oldRpcs = AgentRpcs.omit("agent.logs");
        const oldServer = {
          connects: [] as Array<AgentConnect>,
          streams: [] as Array<Queue.Queue<AgentCommand, Cause.Done>>,
          reports: [] as Array<AgentReport>,
          logsAttempts: 0,
        };
        const oldHandlers = oldRpcs.toLayer(
          Effect.succeed(
            oldRpcs.of({
              "agent.connect": (payload) =>
                Stream.unwrap(
                  Effect.gen(function* () {
                    const queue = yield* Queue.unbounded<
                      AgentCommand,
                      Cause.Done
                    >();
                    oldServer.connects.push(payload);
                    oldServer.streams.push(queue);
                    return Stream.fromQueue(queue);
                  }),
                ),
              "agent.report": (report) =>
                Effect.sync(() => void oldServer.reports.push(report)),
              "agent.profileCommit": () => Effect.succeed({ accepted: true }),
            }),
          ),
        );
        const oldProtocol = Layer.effect(
          RpcServer.Protocol,
          Effect.gen(function* () {
            const { protocol, httpEffect } =
              yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
            const router = yield* HttpRouter.HttpRouter;
            yield* router.add("GET", "/agent", httpEffect);
            return protocol;
          }),
        );
        const oldTestServer = HttpRouter.serve(
          RpcServer.layer(oldRpcs).pipe(
            Layer.provide(oldProtocol),
            Layer.provide(oldHandlers),
            Layer.provide(RpcSerialization.layerNdjson),
          ),
          { disableLogger: true, disableListenLog: true },
        ).pipe(
          Layer.provideMerge(
            BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }),
          ),
        );
        const oldContext = yield* Layer.build(oldTestServer);
        const oldAddress = yield* HttpServer.HttpServer.useSync(
          (s) => s.address,
        ).pipe(Effect.provideContext(oldContext));
        if (!("port" in oldAddress)) throw new Error("expected a TCP address");

        const sink = LogSink.make();
        sink.push({
          at: new Date(0).toISOString(),
          source: "agent",
          level: "Info",
          message: "should never reach the old orchestrator",
        });
        const warnings: Array<unknown> = [];
        const capture = Logger.make(({ message }) => {
          const text = JSON.stringify(message);
          if (text.includes("Orchestrator does not accept logs"))
            warnings.push(message);
        });
        yield* buildWithSink(sink, {
          orchestratorUrl: `ws://127.0.0.1:${oldAddress.port}/agent`,
        }).pipe(Effect.provide(Logger.layer([capture])));

        yield* waitUntil(() => oldServer.streams.length === 1);
        // Старый оркестратор не умеет agent.logs — первая же попытка отправки
        // (фоновый shipLogs) выключает её для этого соединения.
        yield* waitUntil(() => warnings.length === 1, 8000);
        // Строка, добавленная уже после выключения отправки: shipTick её
        // никогда не возьмёт (проверка `logsDisabled` раньше `sink.take`) —
        // FlushLogs должен вести себя так же, а не всё равно пытаться послать.
        sink.push({
          at: new Date(0).toISOString(),
          source: "agent",
          level: "Info",
          message: "after disable",
        });
        yield* Queue.offer(oldServer.streams[0]!, {
          _tag: "FlushLogs",
          flushId: "f-disabled",
        });
        // Даём время — если бы FlushLogs пытался отправить agent.logs,
        // соединение бы оборвалось (старый RpcServer не знает этот RPC и
        // падает дефектом, а не типизированной ошибкой).
        yield* Effect.sleep(500);
        yield* waitUntil(() => oldServer.streams.length === 1, 3000);
        expect(sink.pending()).toBeGreaterThan(0);
      }).pipe(
        Effect.scoped,
        Effect.provideService(References.MinimumLogLevel, "Info"),
        Effect.runPromise,
      ),
    15_000,
  );

  it(
    "old orchestrator without agent.logs: reports keep flowing, logs disabled after exactly one warning",
    () =>
      Effect.gen(function* () {
        const oldRpcs = AgentRpcs.omit("agent.logs");
        const oldServer = {
          connects: [] as Array<AgentConnect>,
          streams: [] as Array<Queue.Queue<AgentCommand, Cause.Done>>,
          reports: [] as Array<AgentReport>,
        };
        const oldHandlers = oldRpcs.toLayer(
          Effect.succeed(
            oldRpcs.of({
              "agent.connect": (payload) =>
                Stream.unwrap(
                  Effect.gen(function* () {
                    const queue = yield* Queue.unbounded<
                      AgentCommand,
                      Cause.Done
                    >();
                    oldServer.connects.push(payload);
                    oldServer.streams.push(queue);
                    return Stream.fromQueue(queue);
                  }),
                ),
              "agent.report": (report) =>
                Effect.sync(() => void oldServer.reports.push(report)),
              "agent.profileCommit": () => Effect.succeed({ accepted: true }),
            }),
          ),
        );
        const oldProtocol = Layer.effect(
          RpcServer.Protocol,
          Effect.gen(function* () {
            const { protocol, httpEffect } =
              yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
            const router = yield* HttpRouter.HttpRouter;
            yield* router.add("GET", "/agent", httpEffect);
            return protocol;
          }),
        );
        const oldTestServer = HttpRouter.serve(
          RpcServer.layer(oldRpcs).pipe(
            Layer.provide(oldProtocol),
            Layer.provide(oldHandlers),
            Layer.provide(RpcSerialization.layerNdjson),
          ),
          { disableLogger: true, disableListenLog: true },
        ).pipe(
          Layer.provideMerge(
            BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }),
          ),
        );
        const oldContext = yield* Layer.build(oldTestServer);
        const oldAddress = yield* HttpServer.HttpServer.useSync(
          (s) => s.address,
        ).pipe(Effect.provideContext(oldContext));
        if (!("port" in oldAddress)) throw new Error("expected a TCP address");

        const sink = LogSink.make();
        sink.push({
          at: new Date(0).toISOString(),
          source: "agent",
          level: "Info",
          message: "should never reach the old orchestrator",
        });
        const warnings: Array<unknown> = [];
        const capture = Logger.make(({ message }) => {
          const text = JSON.stringify(message);
          if (text.includes("Orchestrator does not accept logs"))
            warnings.push(message);
        });

        const { monitorReports } = yield* buildWithSink(sink, {
          orchestratorUrl: `ws://127.0.0.1:${oldAddress.port}/agent`,
        }).pipe(Effect.provide(Logger.layer([capture])));

        yield* waitUntil(() => oldServer.connects.length === 1);
        // Старый оркестратор принял agent.connect и работает как обычно —
        // отсутствие agent.logs не должно задевать отчёты.
        yield* Queue.offer(monitorReports, { _tag: "WorkerStats", stats });
        yield* waitUntil(() => oldServer.reports.length === 1);
        expect(oldServer.reports[0]).toEqual({ _tag: "WorkerStats", stats });

        yield* waitUntil(() => warnings.length === 1);
        // Дальше отправка выключена — вторых попыток (и предупреждений) нет.
        yield* Effect.sleep(1100);
        expect(warnings.length).toBe(1);
      }).pipe(
        Effect.scoped,
        Effect.provideService(References.MinimumLogLevel, "Info"),
        Effect.runPromise,
      ),
    15_000,
  );
});
