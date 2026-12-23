// Общие помощники тестов оркестратора: фейковый хаб, окружение `run`,
// фикстуры БД (пользователи, воркеры, сессии), тестовый конфиг и сравнение
// через JSON.
import { fileURLToPath } from "node:url";
import { expect } from "bun:test";
import {
  Db,
  gamestoreApps,
  games,
  sessions,
  sha256Hex,
  user,
  workerClasses,
  workerCredentials,
  workers,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import type {
  AgentCommand,
  AgentRoles,
  CloudInfra,
  OwnGamePackage,
  WorkerHardware,
  WorkerStats,
  WorkerVersions,
} from "@cg/rpc";
import { eq } from "drizzle-orm";
import {
  Effect,
  Layer,
  Option,
  PubSub,
  Redacted,
  References,
  type Scope,
  Stream,
} from "effect";
import {
  AgentHub,
  type AgentHubEvent,
  type AgentHubShape,
  type WorkerInfo,
} from "../src/agents/AgentHub";
import {
  type CreateServerRequest,
  Selectel,
  SelectelError,
} from "../src/cloud/Selectel";
import {
  OrchestratorConfig,
  type OrchestratorConfigValues,
} from "../src/config";
import { EpicTokens } from "../src/epic/EpicTokens";
import {
  SessionRunner,
  type SessionRunnerOptions,
} from "../src/sessions/SessionRunner";
import type { SteamLoginSeeds } from "../src/steamLogin/SteamLoginSeeds";
import { SteamLoginSeedsTest, testSeedKey } from "./seedKey";

/** Тестовый `PROFILE_KEY`: 32 байта 0x02 в base64. */
export const testProfileKey = Buffer.alloc(32, 2).toString("base64");

/** `RELAY_SECRET` тестового конфига (заголовок `x-cg-relay-secret` к relay). */
export const testRelaySecret = "test-relay-secret-test-relay-secret-0001";

/** Подделка бинарника плагина compose для `GET /agent/docker-compose`. */
export const testDockerComposeBin = fileURLToPath(
  new URL("./fixtures/fake-docker-compose", import.meta.url),
);

/** Конфиг оркестратора для тестов HTTP: все секреты — заметные строки-метки. */
export const testOrchestratorConfigValues: OrchestratorConfigValues = {
  port: 0,
  databaseUrl: Redacted.make("postgres://unused"),
  publicUrl: "https://game.example.ru",
  relayPort: 0,
  relaySecret: Redacted.make(testRelaySecret),
  s3PublicEndpoint: "https://s3.game.example.ru",
  s3Endpoint: "http://cg-rustfs:9000",
  s3Bucket: "cg-profiles",
  s3AccessKey: Redacted.make("test-s3-access"),
  s3SecretKey: Redacted.make("test-s3-secret"),
  profileKey: Redacted.make(testProfileKey),
  cgVersion: "1.2.3",
  registry: Option.some({
    server: "registry.example.ru",
    username: "cg-pull",
    password: Redacted.make("test-registry-password"),
  }),
  seedKey: testSeedKey,
  cloudInstallTag: "game.example.ru",
  selectel: Option.none(),
  selectelRegion: "ru-6",
  dockerComposeBin: testDockerComposeBin,
  ownGamesS3: Option.some({
    publicEndpoint: "https://s3.game.example.ru",
    endpoint: "http://cg-rustfs:9000",
    bucket: "cg-own-games",
    accessKey: Redacted.make("test-own-games-access"),
    secretKey: Redacted.make("test-own-games-secret"),
  }),
};

export const TestOrchestratorConfig = Layer.succeed(
  OrchestratorConfig,
  testOrchestratorConfigValues,
);

/**
 * Сервер, как его заводит админка (строка `workers` без IP и слотов, по
 * желанию — в регионе), уже обменявший код на постоянный токен `token`
 * (в `worker_credentials` — только его хэш).
 */
export const seedWorker = (
  id: string,
  opts: { readonly regionId?: string; readonly token: string },
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(workers)
      .values({ id, publicIp: "", slots: 0, regionId: opts.regionId ?? null });
    yield* db.insert(workerCredentials).values({
      workerId: id,
      tokenHash: sha256Hex(opts.token),
      tokenIssuedAt: new Date(),
    });
  });

/** Фейковый хаб: подключённые воркеры и отправленные команды — в памяти. */
export const makeFakeHub = () => {
  const infos = new Map<string, WorkerInfo>();
  const sent: Array<{ workerId: string; command: AgentCommand }> = [];
  const state: {
    dropSends: boolean;
    refuse: (workerId: string, command: AgentCommand) => boolean;
    /** Ответ `requestLogFlush` на следующий вызов. */
    flush: "wait" | "go";
    flushed: Array<string>;
    /** Воркеры, для которых реально вызван `requestLogFlush`: повтор после "go" недопустим. */
    flushCalls: Array<string>;
  } = {
    dropSends: false,
    refuse: () => false,
    flush: "go",
    flushed: [],
    flushCalls: [],
  };
  const events = Effect.runSync(PubSub.unbounded<AgentHubEvent>());
  const hub: AgentHubShape = {
    send: (workerId, command) =>
      Effect.sync(() => {
        if (
          state.dropSends ||
          !infos.has(workerId) ||
          state.refuse(workerId, command)
        )
          return false;
        sent.push({ workerId, command });
        return true;
      }),
    connected: () => new Set(infos.keys()),
    info: (workerId) => infos.get(workerId),
    workerOf: () => undefined,
    tokenHash: () => undefined,
    disconnect: () => Effect.die("fake hub"),
    events,
    subscribe: PubSub.subscribe(events),
    connect: () => Stream.die("fake hub"),
    report: () => Effect.die("fake hub"),
    requestLogFlush: (workerId) => {
      state.flushCalls.push(workerId);
      return Effect.succeed(state.flush);
    },
    logsFlushed: (_clientId, flushId) => {
      state.flushed.push(flushId);
    },
  };
  return { hub, infos, sent, state };
};
export type FakeHub = ReturnType<typeof makeFakeHub>;

export type Env =
  | Db
  | AgentHub
  | EpicTokens
  | SessionRunner
  | SteamLoginSeeds
  | Selectel
  | Scope.Scope;

/**
 * Прогоняет тест с фейковым хабом и полным окружением оркестратора.
 * `Scheduler.tick` читает `EpicTokens` даже для обычных Steam-сессий (EGS-ветка
 * `placeOne` видна типам безусловно) — здесь это фейк без единой привязки (`EpicTokens.fake({})`);
 * тестам самой EGS-ветки (`egsScheduler.test.ts`) нужны разные коды на
 * пользователя — у них свой `run` с этим слоем вместо настроенного здесь.
 */
export const run = <A, E>(
  body: (fake: FakeHub) => Effect.Effect<A, E, Env>,
  options: SessionRunnerOptions = {},
) => {
  const fake = makeFakeHub();
  return Effect.runPromise(
    Effect.scoped(body(fake)).pipe(
      Effect.provideService(References.MinimumLogLevel, "Error"),
      Effect.provide(
        SessionRunner.layerWithoutLoops(options).pipe(
          Layer.provideMerge(Layer.succeed(AgentHub, fake.hub)),
          Layer.provideMerge(SteamLoginSeedsTest),
          Layer.provideMerge(EpicTokens.fake({})),
          // Selectel без учётных данных (как установка без облака); тесты
          // облака подменяют его фейком (`makeFakeSelectel`).
          Layer.provideMerge(Selectel.notConfigured),
          Layer.provideMerge(DbTest),
          Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
        ),
      ),
    ),
  );
};

export const at = (base: Date, seconds: number) =>
  new Date(base.getTime() + seconds * 1000);

/**
 * `toMatchObject` в Bun не сравнивает значения `Date` (любые две даты «совпадают»),
 * поэтому сравниваем через JSON: даты становятся ISO-строками.
 */
const json = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
export const like = (actual: unknown, expected: unknown) =>
  expect(json(actual)).toMatchObject(json(expected) as object);

/** Имя класса по умолчанию для ранга (совпадает с сидом миграции на `rank 1`). */
const classNameOf = (rank: number) =>
  rank === 1 ? "Стандарт" : `Класс ${rank}`;

/**
 * Находит класс воркера с данным `rank` или заводит его (тесты чистят таблицы
 * и не зависят от строки, которую сеет миграция).
 */
const classIdByRank = (rank: number) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [existing] = yield* db
      .select({ id: workerClasses.id })
      .from(workerClasses)
      .where(eq(workerClasses.rank, rank));
    if (existing !== undefined) return existing.id;
    const [created] = yield* db
      .insert(workerClasses)
      .values({ name: classNameOf(rank), rank })
      .returning({ id: workerClasses.id });
    return created!.id;
  });

/**
 * `workers.stats` минимально достаточный для планировщика: нагрузка —
 * заглушки, важен только `ownGames` (раскатанные на воркере пакеты своих игр,
 * `hasPackage`).
 */
const statsWith = (
  ownGamesList: ReadonlyArray<OwnGamePackage>,
): WorkerStats => ({
  cpuPercent: 0,
  memory: { totalBytes: 0, usedBytes: 0, cacheBytes: 0 },
  gpus: [],
  filesystems: [],
  uptimeSeconds: 0,
  ownGames: ownGamesList,
});

/**
 * `workers.versions` подключённого агента: клиент Steam собран
 * (`steamClientBuiltAt` не `null`) — без этого `eligibleWorkers` не даёт
 * воркеру Steam-игры.
 */
export const versionsWithSteamClient: WorkerVersions = {
  agentCommit: "test",
  sessionImage: "cg-session:test",
  driver: null,
  steamClientBuiltAt: "2026-11-01T00:00:00.000Z",
  // Агент этой ветки умеет игры EGS (`hasEgsSupport`); старый — `connectWorker(…, { egs: false })`.
  egs: true,
};

/**
 * Игра `appId` в библиотеке сервера `workerId` (строка `gamestore_apps`,
 * своя у каждого сервера); строка `games` заводится,
 * если её ещё нет. `deletingAt` — админ удаляет игру с этого сервера.
 */
export const installOn = (
  workerId: string,
  appId: number,
  opts: { readonly deletingAt?: Date; readonly buildId?: string } = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(games)
      .values({ appId, name: `App ${appId}` })
      .onConflictDoNothing();
    yield* db
      .insert(gamestoreApps)
      .values({
        workerId,
        appId,
        sizeBytes: 1,
        buildId: opts.buildId ?? "1",
        deletingAt: opts.deletingAt ?? null,
      })
      .onConflictDoNothing();
  });

/**
 * Агент воркера подключён: строка `workers` (как пишет хаб) + запись в фейке.
 * По умолчанию класс — «Стандарт» (`rank 1`, заводится, если его ещё нет);
 * `classRank: null` — воркер без класса (сессий не берёт).
 * `ownGames` — пакеты своих игр, которые воркер уже раскатал (`workers.stats`);
 * нет опции — `stats` пустой (ни одного пакета).
 * `roles` — роли агента (по умолчанию `worker`; ставить игры — `gamestore`).
 * `library` — Steam-игры, уже стоящие в библиотеке этого сервера (по
 * умолчанию Dota 2, `570`, — большинство тестов размещают именно её).
 * `steamClient: false` — шаблон клиента Steam не собран
 * (`versions.steamClientBuiltAt = null`), Steam-игр сервер не берёт.
 * `egs: false` — агент старше EGS (в `versions` нет `egs`): игры Epic Games
 * Store ему не дают.
 * `sharedLibrary` — что агент сообщил об общей библиотеке в `agent.connect`.
 */
export const connectWorker = (
  fake: FakeHub,
  workerId: string,
  slots: number,
  opts: {
    readonly classRank?: number | null;
    readonly hardware?: WorkerHardware;
    readonly ownGames?: ReadonlyArray<OwnGamePackage>;
    readonly roles?: AgentRoles;
    readonly library?: ReadonlyArray<number>;
    readonly steamClient?: boolean;
    readonly egs?: boolean;
    readonly capabilities?: ReadonlyArray<string>;
    readonly sharedLibrary?: "ready" | "unavailable";
  } = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const classRank = opts.classRank === undefined ? 1 : opts.classRank;
    const classId = classRank === null ? null : yield* classIdByRank(classRank);
    const roles = opts.roles ?? ["worker"];
    yield* db
      .insert(workers)
      .values({
        id: workerId,
        publicIp: "203.0.113.7",
        slots,
        classId,
        roles: [...roles],
        hardware: opts.hardware ?? null,
        versions: (() => {
          const { egs: _egs, ...withoutEgs } = versionsWithSteamClient;
          const base =
            opts.egs === false ? withoutEgs : versionsWithSteamClient;
          return opts.steamClient === false
            ? { ...base, steamClientBuiltAt: null }
            : base;
        })(),
        stats: opts.ownGames === undefined ? null : statsWith(opts.ownGames),
      })
      .onConflictDoNothing();
    for (const appId of opts.library ?? [570])
      yield* installOn(workerId, appId);
    fake.infos.set(workerId, {
      workerId,
      publicIp: "203.0.113.7",
      slots,
      udpPortBase: 59000,
      roles,
      ...(opts.capabilities !== undefined && {
        capabilities: opts.capabilities,
      }),
      ...(opts.sharedLibrary !== undefined && {
        sharedLibrary: opts.sharedLibrary,
      }),
    });
  });

/**
 * Служебный сервер, которого нет на связи (в фейковом хабе его нет): у него
 * в библиотеке Dota 2 (`seedUsers`). Библиотека своя у каждого сервера, а игра
 * на неподключённом сервере для размещения не в счёт — тесты планировщика не
 * должны от него зависеть.
 */
export const LIBRARY_FIXTURE_WORKER = "library-fixture";

/**
 * Игра 570 (Dota 2) + пользователи `ids`. Dota 2 стоит на
 * `LIBRARY_FIXTURE_WORKER` (не на связи); подключённым воркерам её ставит
 * `connectWorker` (опция `library`).
 */
export const seedUsers = (...ids: string[]) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(games)
      .values({ appId: 570, name: "Dota 2" })
      .onConflictDoNothing();
    yield* db
      .insert(workers)
      .values({
        id: LIBRARY_FIXTURE_WORKER,
        publicIp: "203.0.113.8",
        slots: 0,
        roles: ["worker", "gamestore"],
      })
      .onConflictDoNothing();
    yield* installOn(LIBRARY_FIXTURE_WORKER, 570);
    for (const id of ids)
      yield* db.insert(user).values({
        id,
        name: id,
        email: `${id}@steam.invalid`,
        emailVerified: false,
      });
  });

export const insertSession = (values: {
  id: string;
  userId: string;
  appId?: number;
  state?: (typeof sessions.$inferInsert)["state"];
  workerId?: string;
  slot?: number;
  createdAt?: Date;
  stateSince?: Date;
  clientSeenAt?: Date;
  lastInputAt?: Date;
  agentSeenAt?: Date;
  stopRequestedAt?: Date;
  queuePriority?: number;
  streamUrl?: string;
  streamToken?: string;
  streamProtected?: boolean;
  accessVersion?: number;
  accessAppliedVersion?: number | null;
  shareCode?: string;
  steamDialogTitle?: string | null;
  steamDialogSince?: Date | null;
  steamDialogLast?: string | null;
}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(sessions).values({ appId: 570, ...values });
  });

/** Сервер в фейковом Selectel: то, что видит `getServer`, плюс запрос создания. */
export interface FakeServer {
  id: string;
  name: string;
  status: string;
  fault: string | null;
  metadata: Readonly<Record<string, string>>;
  volumeIds: ReadonlyArray<string>;
  request: CreateServerRequest;
  /** Текст, который вернёт `consoleOutput` (пусто по умолчанию, тест пишет через `setConsole`). */
  console: string;
}

/** Методы `Selectel`, у которых фейк умеет подменять ответ ошибкой. */
export type FakeSelectelMethod = Exclude<
  keyof Selectel["Service"],
  "configured"
>;

/** Инфраструктура, которую «создаёт» `ensureInfra` фейка. */
export const fakeInfra: CloudInfra = {
  networkId: "net-1",
  subnetId: "subnet-1",
  routerId: "router-1",
  securityGroupId: "sg-1",
  externalNetworkId: "ext-1",
};

/**
 * Фейковый Selectel: серверы, диски и плавающие IP — в памяти; статус
 * сервера задаёт тест (`setStatus`), новый сервер — `BUILD` с одним диском
 * `in-use`. Удаление диска, привязанного к ещё существующему серверу, падает,
 * как в Selectel. `deleteDelayed` — `deleteServer` принимает запрос, но
 * сервер не исчезает (Nova удаляет асинхронно). `fail(method, error, times)` —
 * следующие `times` вызовов метода (по умолчанию все) падают этой ошибкой.
 * Каждый вызов записывается в `calls`.
 */
export const makeFakeSelectel = () => {
  const servers = new Map<string, FakeServer>();
  const volumes = new Map<
    string,
    { id: string; status: string; metadata: Readonly<Record<string, string>> }
  >();
  const fips = new Map<
    string,
    { id: string; address: string; portId: string | null; tag: string }
  >();
  const calls: Array<{
    method: FakeSelectelMethod;
    args: ReadonlyArray<unknown>;
  }> = [];
  const failures = new Map<
    FakeSelectelMethod,
    { error: SelectelError; left: number }
  >();
  const state = {
    servers,
    volumes,
    fips,
    calls,
    deleteDelayed: false,
    quota: 12,
    tokenExpiresAt: null as Date | null,
    /** Учётные данные «заданы» (`Selectel.configured`). */
    configured: true,
  };
  let seq = 0;
  const next = (prefix: string) => `${prefix}-${++seq}`;

  /** Вызов метода: запись в `calls`, затем подменённая ошибка или `body`. */
  const call = <A>(
    method: FakeSelectelMethod,
    args: ReadonlyArray<unknown>,
    body: () => A,
  ): Effect.Effect<A, SelectelError> =>
    Effect.suspend(() => {
      calls.push({ method, args });
      const failure = failures.get(method);
      if (failure !== undefined && failure.left > 0) {
        failure.left -= 1;
        return Effect.fail(failure.error);
      }
      return Effect.try({
        try: body,
        catch: (e) =>
          e instanceof SelectelError
            ? e
            : new SelectelError({
                kind: "api",
                message: String(e),
                status: null,
              }),
      });
    });

  const shape: Selectel["Service"] = {
    get configured() {
      return state.configured;
    },
    createFloatingIp: (externalNetworkId, tag) =>
      call("createFloatingIp", [externalNetworkId, tag], () => {
        const id = next("fip");
        const address = `198.51.100.${seq}`;
        fips.set(id, { id, address, portId: null, tag });
        return { id, address };
      }),
    associateFloatingIp: (fipId, serverId) =>
      call("associateFloatingIp", [fipId, serverId], () => {
        const fip = fips.get(fipId);
        if (fip === undefined || !servers.has(serverId))
          throw new SelectelError({
            kind: "api",
            message: "нет IP или сервера",
            status: 404,
          });
        fip.portId = `port-${serverId}`;
      }),
    createServer: (request) =>
      call("createServer", [request], () => {
        const id = next("srv");
        const volumeId = next("vol");
        volumes.set(volumeId, { id: volumeId, status: "in-use", metadata: {} });
        servers.set(id, {
          id,
          name: request.name,
          status: "BUILD",
          fault: null,
          metadata: request.metadata,
          volumeIds: [volumeId],
          request,
          console: "",
        });
        return { id };
      }),
    getServer: (id) =>
      call("getServer", [id], () => {
        const server = servers.get(id);
        return server === undefined
          ? Option.none()
          : Option.some({
              id: server.id,
              name: server.name,
              status: server.status,
              metadata: server.metadata,
              volumeIds: server.volumeIds,
              fault: server.fault,
            });
      }),
    listServers: () =>
      call("listServers", [], () =>
        [...servers.values()].map((s) => ({
          id: s.id,
          name: s.name,
          status: s.status,
          metadata: s.metadata,
          volumeIds: s.volumeIds,
          fault: s.fault,
        })),
      ),
    deleteServer: (id) =>
      call("deleteServer", [id], () => {
        if (state.deleteDelayed) return;
        const server = servers.get(id);
        if (server === undefined) return;
        servers.delete(id);
        for (const volumeId of server.volumeIds) {
          const volume = volumes.get(volumeId);
          if (volume !== undefined) volume.status = "available";
        }
        for (const fip of fips.values())
          if (fip.portId === `port-${id}`) fip.portId = null;
      }),
    tagVolume: (id, metadata) =>
      call("tagVolume", [id, metadata], () => {
        const volume = volumes.get(id);
        if (volume === undefined)
          throw new SelectelError({
            kind: "api",
            message: "нет диска",
            status: 404,
          });
        volume.metadata = metadata;
      }),
    listVolumes: () => call("listVolumes", [], () => [...volumes.values()]),
    deleteVolume: (id) =>
      call("deleteVolume", [id], () => {
        const volume = volumes.get(id);
        if (volume === undefined) return;
        if (volume.status === "in-use")
          throw new SelectelError({
            kind: "api",
            message: `диск ${id} ещё подключён`,
            status: 400,
          });
        volumes.delete(id);
      }),
    listFloatingIps: (tag) =>
      call("listFloatingIps", [tag], () =>
        [...fips.values()]
          .filter((f) => f.tag === tag)
          .map(({ id, address, portId }) => ({ id, address, portId })),
      ),
    deleteFloatingIp: (id) =>
      call("deleteFloatingIp", [id], () => {
        fips.delete(id);
      }),
    floatingIpQuota: () => call("floatingIpQuota", [], () => state.quota),
    ensureInfra: (tag) => call("ensureInfra", [tag], () => fakeInfra),
    tokenExpiresAt: () =>
      call("tokenExpiresAt", [], () => state.tokenExpiresAt),
    consoleOutput: (id) =>
      call("consoleOutput", [id], () => servers.get(id)?.console ?? ""),
  };

  return {
    layer: Layer.succeed(Selectel, shape),
    state,
    /** Следующие `times` вызовов `method` падают ошибкой `error`. */
    fail: (
      method: FakeSelectelMethod,
      error: SelectelError,
      times = Number.POSITIVE_INFINITY,
    ) => {
      failures.set(method, { error, left: times });
    },
    /** Снять все подменённые ошибки. */
    clearFailures: () => failures.clear(),
    /** Статус сервера у Selectel (`ACTIVE`, `ERROR` с `fault` и т. п.). */
    setStatus: (id: string, status: string, fault: string | null = null) => {
      const server = servers.get(id);
      if (server === undefined)
        throw new Error(`fake selectel: нет сервера ${id}`);
      server.status = status;
      server.fault = fault;
    },
    /** Текст консоли, который вернёт `consoleOutput`. */
    setConsole: (id: string, text: string) => {
      const server = servers.get(id);
      if (server === undefined)
        throw new Error(`fake selectel: нет сервера ${id}`);
      server.console = text;
    },
    /** Вызовы метода `method` в порядке поступления (аргументы). */
    callsOf: (method: FakeSelectelMethod) =>
      calls.filter((c) => c.method === method).map((c) => c.args),
  };
};
export type FakeSelectel = ReturnType<typeof makeFakeSelectel>;
