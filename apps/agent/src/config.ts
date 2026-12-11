// Секреты — только Redacted. S3 профилей и PROFILE_KEY отдаёт главный
// (RemoteConfig.ts); из секретов в окружении агента только WORKER_TOKEN.
import { relative } from "node:path";
import type { AgentRoles } from "@cg/rpc";
import {
  Config,
  Context,
  Effect,
  Layer,
  Option,
  Schema,
  SchemaIssue,
} from "effect";
import {
  fetchRemoteConfig,
  type RemoteConfigError,
  type RemoteConfigValues,
} from "./RemoteConfig";

/** Формат `newWorkerToken` (`packages/db/src/workerTokens.ts`): 32 байта base64url. */
const workerTokenPattern = /^cgw_[A-Za-z0-9_-]{43}$/;

/**
 * Без `,` и `:`: пути попадают в опцию `o=` overlay-тома
 * (`lowerdir=…,upperdir=…`) и в bind `источник:цель`.
 */
const HostDir = (name: string) =>
  Config.schema(Schema.String.check(Schema.isPattern(/^\/[^,:\s]*$/)), name);

const configError = (message: string) =>
  Config.fail(
    new Schema.SchemaError(new SchemaIssue.InvalidValue({ message })),
  );

type Role = AgentRoles[number];
const isRole = (name: string): name is Role =>
  name === "worker" || name === "gamestore";

const roles = Config.String("ROLES").pipe(
  Config.withDefault("worker"),
  Config.flatMap((text) => {
    const names = [
      ...new Set(
        text
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name !== ""),
      ),
    ];
    const unknown = names.filter((name) => !isRole(name));
    if (unknown.length > 0)
      return configError(`ROLES: unknown role(s) ${unknown.join(", ")}`);
    const valid = names.filter(isRole);
    if (valid.length === 0) return configError("ROLES: no roles given");
    return Config.succeed<AgentRoles>(valid);
  }),
);

const overlapping = (a: string, b: string) => {
  const inside = (parent: string, child: string) => {
    const path = relative(parent, child);
    return path === "" || !(path === ".." || path.startsWith("../"));
  };
  return inside(a, b) || inside(b, a);
};

const fields = Config.all({
  /** `workers.id` в БД оркестратора. */
  workerId: Config.NonEmptyString("WORKER_ID"),
  /** Напр. `ws://cg-orchestrator:3001/agent`. */
  orchestratorUrl: Config.schema(
    Schema.String.check(Schema.isPattern(/^wss?:\/\/\S+$/)),
    "ORCHESTRATOR_URL",
  ),
  /**
   * Выдаёт обмен кода подключения (`POST /agent/enroll`); идёт в
   * `Authorization: Bearer` апгрейда `GET /agent`, `agent.connect` и `GET /agent/config`.
   */
  workerToken: Config.schema(
    Schema.Redacted(Schema.String.check(Schema.isPattern(workerTokenPattern))),
    "WORKER_TOKEN",
  ),
  /** Кандидат WebRTC (`SELKIES_WEBRTC_PUBLIC_IP`). */
  publicIp: Config.NonEmptyString("WORKER_PUBLIC_IP"),
  /** Один слот — одна GPU целиком. */
  slots: Config.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })),
    "SLOTS",
  ).pipe(Config.withDefault(1)),
  /** Слот `i` — UDP-порт `udpPortBase + i`. */
  udpPortBase: Config.Port("UDP_PORT_BASE").pipe(Config.withDefault(59000)),
  /** Напр. `cg-session:550.163.01`. */
  sessionImage: Config.NonEmptyString("SESSION_IMAGE"),
  /** Ставит деплой; не задан или пуст — `unknown`. Уходит в `WorkerVersions` (блок «Версии» админки). */
  agentCommit: Config.String("CG_COMMIT").pipe(
    Config.withDefault(""),
    Config.map((commit) => commit.trim() || "unknown"),
  ),
  sessionNetwork: Config.NonEmptyString("SESSION_NETWORK").pipe(
    Config.withDefault("cg-sessions"),
  ),
  /**
   * `libnvidia-allocator.so.<ver>` на хосте (Debian:
   * `/usr/lib/x86_64-linux-gnu/nvidia/current/…`) — GBM-бэкенд NVIDIA в контейнере.
   */
  gbmAllocatorPath: Config.option(Config.NonEmptyString("GBM_ALLOCATOR_PATH")),
  dockerSocket: Config.NonEmptyString("DOCKER_SOCKET").pipe(
    Config.withDefault("/var/run/docker.sock"),
  ),
  /** Деплой ставит тег релиза; уходит в `WorkerVersions.agentVersion`. */
  cgVersion: Config.String("CG_VERSION").pipe(Config.withDefault("dev")),
  /** Внутри — `steamapps/`: lower для `steamapps` сессий. */
  libraryDir: HostDir("LIBRARY_DIR"),
  /** Чистый клиент Steam: lower для `~/.local/share/Steam` сессий. */
  steamClientDir: HostDir("STEAM_CLIENT_DIR"),
  /** upper/work overlay-слоёв сессий, `<SCRATCH_DIR>/<sessionId>/…`. */
  scratchDir: HostDir("SCRATCH_DIR"),
  /** `worker` — сессии, `gamestore` — установка игр в общую библиотеку. */
  roles,
  /** Та же ФС, что `LIBRARY_DIR`: готовая игра переносится в библиотеку `rename`. */
  installScratchDir: Config.option(HostDir("INSTALL_SCRATCH_DIR")),
  /** Не задан — агент своих игр не умеет (`WorkerStats.ownGames` не присылается). */
  gamesDir: Config.option(HostDir("GAMES_DIR")),
  /**
   * Точка монтирования общей библиотеки (NFS). Не задан — сервер без общего режима:
   * `AgentConnect.sharedLibrary` и ФС `sharedLibrary` в `WorkerStats` не присылаются.
   */
  sharedLibraryDir: Config.option(HostDir("SHARED_LIBRARY_DIR")),
  /**
   * ГиБ на ФС `SCRATCH_DIR`/`INSTALL_SCRATCH_DIR`: меньше — `StartSession` и
   * `InstallGame` отклоняются, чтобы upper-слои не заполнили общий диск хоста.
   */
  minFreeGb: Config.schema(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    "MIN_FREE_GB",
  ).pipe(Config.withDefault(20)),
});

const firstOverlap = (
  pairs: ReadonlyArray<readonly [string, string, string, string]>,
) => pairs.find(([, a, , b]) => overlapping(a, b));

/**
 * Каталоги scratch агент при старте чистит от «чужих» подкаталогов (`rm -rf`
 * от root), поэтому они не должны совпадать или быть вложены (в любую сторону)
 * ни друг с другом, ни с `LIBRARY_DIR`, `STEAM_CLIENT_DIR`, `GAMES_DIR` и
 * `SHARED_LIBRARY_DIR`.
 */
export const agentConfig = fields.pipe(
  Config.flatMap((values) => {
    const scratch = ["SCRATCH_DIR", values.scratchDir] as const;
    const shared = [
      ["LIBRARY_DIR", values.libraryDir],
      ["STEAM_CLIENT_DIR", values.steamClientDir],
    ] as const;
    const pairs: Array<readonly [string, string, string, string]> = shared.map(
      ([name, dir]) => [...scratch, name, dir] as const,
    );
    if (values.roles.includes("gamestore")) {
      if (Option.isNone(values.installScratchDir))
        return configError(
          "INSTALL_SCRATCH_DIR is required for role gamestore",
        );
      const install = [
        "INSTALL_SCRATCH_DIR",
        values.installScratchDir.value,
      ] as const;
      pairs.push(
        [...install, ...scratch],
        ...shared.map(([name, dir]) => [...install, name, dir] as const),
      );
    }
    if (Option.isSome(values.gamesDir)) {
      const games = ["GAMES_DIR", values.gamesDir.value] as const;
      pairs.push([...games, ...scratch]);
      if (Option.isSome(values.installScratchDir))
        pairs.push([
          ...games,
          "INSTALL_SCRATCH_DIR",
          values.installScratchDir.value,
        ]);
    }
    if (Option.isSome(values.sharedLibraryDir)) {
      const sharedLibrary = [
        "SHARED_LIBRARY_DIR",
        values.sharedLibraryDir.value,
      ] as const;
      pairs.push([...sharedLibrary, ...scratch]);
      if (Option.isSome(values.installScratchDir))
        pairs.push([
          ...sharedLibrary,
          "INSTALL_SCRATCH_DIR",
          values.installScratchDir.value,
        ]);
    }
    const overlap = firstOverlap(pairs);
    if (overlap !== undefined)
      return configError(
        `${overlap[0]} must not be ${overlap[2]} or nested with it`,
      );
    return Config.succeed(values);
  }),
);

export type AgentEnvValues = Config.Success<typeof agentConfig>;

/** Остальной код не различает, что пришло из окружения, а что с главного. */
export type AgentConfigValues = AgentEnvValues & RemoteConfigValues;

/** `wss://h/agent` → `https://h`, `ws://h:3001/agent` → `http://h:3001`. */
export const orchestratorHttpBase = (orchestratorUrl: string): string => {
  const url = new URL(orchestratorUrl);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  return url.origin;
};

/** Сначала окружение, затем конфиг с главного (повторы — в `fetchRemoteConfig`). */
export class AgentConfig extends Context.Service<
  AgentConfig,
  AgentConfigValues
>()("@cg/agent/AgentConfig") {
  static readonly layer: Layer.Layer<
    AgentConfig,
    Config.ConfigError | RemoteConfigError
  > = Layer.effect(
    AgentConfig,
    Effect.gen(function* () {
      const env = yield* agentConfig;
      const remote = yield* fetchRemoteConfig(
        `${orchestratorHttpBase(env.orchestratorUrl)}/agent/config`,
        env.workerToken,
      );
      return { ...env, ...remote };
    }),
  );
}
