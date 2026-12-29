// Steam держится за один сервер загрузки, даже когда тот отдаёт 30 Мбит/с из гигабита:
// сам он уходит только от сервера, который перестал отвечать. Поэтому медленный сервер
// закрывается правилом в сетевом пространстве контейнера установки: на хост и сессии оно
// не действует и исчезает вместе с контейнером.
import { Clock, Duration, Effect } from "effect";
import type { AgentConfigValues } from "../config";
import {
  type ContainerSpec,
  DockerClient,
  type DockerClientShape,
  type DockerError,
} from "../DockerClient";
import { helperSpec, runHelper } from "../Helper";
import { STEAM_DIR } from "../Overlay";

export const CONTENT_LOG = `${STEAM_DIR}/logs/content_log.txt`;

/** Обычная загрузка идёт на сотнях Мбит/с, застрявшая — на 0–40. */
const SLOW_MBPS = 50;
/** Steam пишет скорость раз в минуту: одна медленная строка бывает и на распаковке. */
const SLOW_SAMPLES = 2;
/** Новый сервер должен быть быстрее во столько раз, иначе узкое место — канал. */
const WORTH_SWITCHING = 1.5;
const MAX_SWITCHES = 3;
/** После закрытия сервера Steam ~1 мин стоит на нуле, пока выбирает другой. */
const SWITCH_PAUSE = Duration.minutes(2);
/** Перегрузка сервера временная: через сутки он снова в игре. */
const REMEMBER_FOR = Duration.hours(24);
const POLL = Duration.seconds(10);

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

export const downloadRates = (log: string): ReadonlyArray<number> =>
  [...log.matchAll(/Current download rate: (\d+(?:\.\d+)?) Mbps/g)].map(
    (match) => Number(match[1]),
  );

/** Только свои серверы Steam: за адресами CDN стоят и чужие сайты, в том числе вход Steam. */
export const serverHosts = (log: string): ReadonlyArray<string> => [
  ...new Set(log.match(/\bcache[0-9a-z-]+\.steamcontent\.com\b/g) ?? []),
];

/** Адреса установленных соединений :80/:443 из `/proc/net/tcp`. */
export const connectedAddresses = (tcp: string): ReadonlySet<string> => {
  const found = new Set<string>();
  for (const line of tcp.split("\n")) {
    const match = /^\s*\d+: \S+ ([0-9A-F]{8}):(01BB|0050) 01 /.exec(line);
    if (match === null) continue;
    // Адрес записан числом в порядке байтов x86 — наоборот.
    const bytes = (match[1] as string).match(/../g) ?? [];
    found.add(
      bytes
        .reverse()
        .map((byte) => parseInt(byte, 16))
        .join("."),
    );
  }
  return found;
};

/** Сброс, а не молчаливый DROP: открытые соединения рвутся сразу, без таймаутов TCP. */
export const blockRules = (addresses: ReadonlyArray<string>): string =>
  [
    "add table ip cg_steam",
    "add chain ip cg_steam out { type filter hook output priority 0; }",
    `add rule ip cg_steam out ip daddr { ${addresses.join(", ")} } tcp dport { 80, 443 } reject with tcp reset`,
  ].join("; ");

/** `NET_ADMIN` — у помощника, а не у контейнера, где работает код Steam. */
const blockSpec = (
  config: AgentConfigValues,
  container: string,
  addresses: ReadonlyArray<string>,
): ContainerSpec => ({
  ...helperSpec(config, {
    name: `${container}-net`,
    kind: "block-server",
    user: "0:0",
    entrypoint: ["nft", blockRules(addresses)],
  }),
  network: `container:${container}`,
  capAdd: ["NET_ADMIN"],
});

/**
 * У части хостеров соединение с сервером загрузки открывается и замолкает, а Steam ждёт его
 * минутами. После сброса он сразу открывает новое.
 */
const resetSpec = (
  config: AgentConfigValues,
  container: string,
): ContainerSpec => ({
  ...helperSpec(config, {
    name: `${container}-reset`,
    kind: "reset-connections",
    user: "0:0",
    entrypoint: [
      "ss",
      "-K",
      "-tn",
      "state",
      "established",
      "( dport = :443 or dport = :80 )",
    ],
  }),
  network: `container:${container}`,
  capAdd: ["NET_ADMIN"],
});

export interface SlowServersDeps {
  readonly config: AgentConfigValues;
  readonly docker: DockerClientShape;
}

/** Один на установщик: память о медленных серверах живёт между установками. */
export const makeSlowServers = ({ config, docker }: SlowServersDeps) => {
  const known = new Map<string, number>();

  const block = (container: string, addresses: ReadonlyArray<string>) =>
    runHelper(blockSpec(config, container, addresses), Effect.void).pipe(
      Effect.provideService(DockerClient, docker),
    );

  const addressesOf = (container: string, host: string) =>
    docker.exec(container, ["getent", "ahostsv4", host]).pipe(
      Effect.map(({ stdout }) => [
        ...new Set(
          stdout
            .split("\n")
            .map((line) => line.split(/\s/, 1)[0] ?? "")
            .filter((address) => IPV4.test(address)),
        ),
      ]),
    );

  /** Единственный сервер Steam, к которому есть соединения; их нет или несколько — `undefined`. */
  const onlyServer = (container: string, hosts: ReadonlySet<string>) =>
    Effect.gen(function* () {
      const { stdout } = yield* docker.exec(container, [
        "cat",
        "/proc/net/tcp",
      ]);
      const connected = connectedAddresses(stdout);
      if (connected.size === 0) return undefined;
      const servers = yield* Effect.forEach(
        hosts,
        (host) =>
          addressesOf(container, host).pipe(
            Effect.map((addresses) => ({ host, addresses })),
          ),
        { concurrency: 8 },
      );
      const used = servers.filter(({ addresses }) =>
        addresses.some((address) => connected.has(address)),
      );
      return used.length === 1 ? used[0] : undefined;
    });

  const bestEffort = (
    jobId: string,
    effect: Effect.Effect<void, DockerError>,
  ): Effect.Effect<void> =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Working around a bad Steam server failed", {
          jobId,
          cause,
        }),
      ),
    );

  /** Закрыть уже известные медленные серверы, пока Steam не выбрал один из них. */
  const avoidKnown = (jobId: string, container: string): Effect.Effect<void> =>
    bestEffort(
      jobId,
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        for (const [address, until] of known)
          if (until <= now) known.delete(address);
        if (known.size > 0) yield* block(container, [...known.keys()]);
      }),
    );

  /** Следит за скоростью до конца загрузки (прерывает вызывающий). Установку уронить не может. */
  const guard = (jobId: string, container: string): Effect.Effect<void> =>
    bestEffort(
      jobId,
      Effect.gen(function* () {
        const hosts = new Set<string>();
        let offset = 0;
        let slow = 0;
        let mbps = 0;
        let switches = 0;
        let last:
          | {
              readonly mbps: number;
              readonly addresses: ReadonlyArray<string>;
            }
          | undefined;
        // Первое чтение отдаёт и строки прошлых запусков клиента: из них годятся только имена.
        let measureFrom = Number.POSITIVE_INFINITY;
        while (true) {
          const { stdout } = yield* docker.exec(container, [
            "tail",
            "-c",
            `+${offset + 1}`,
            CONTENT_LOG,
          ]);
          const lines = stdout.slice(0, stdout.lastIndexOf("\n") + 1);
          offset += Buffer.byteLength(lines);
          for (const host of serverHosts(lines)) hosts.add(host);
          const now = yield* Clock.currentTimeMillis;
          if (now >= measureFrom)
            for (const rate of downloadRates(lines)) {
              mbps = rate;
              slow = rate < SLOW_MBPS ? slow + 1 : 0;
            }
          else if (measureFrom === Number.POSITIVE_INFINITY) measureFrom = now;

          if (slow >= SLOW_SAMPLES) {
            slow = 0;
            if (last !== undefined && mbps < last.mbps * WORTH_SWITCHING) {
              for (const address of last.addresses) known.delete(address);
              yield* Effect.logInfo("Another Steam server is no faster", {
                jobId,
                mbps,
                before: last.mbps,
              });
              return;
            }
            const server = yield* onlyServer(container, hosts);
            if (server !== undefined) {
              yield* Effect.logWarning("Slow Steam server, switching", {
                jobId,
                server: server.host,
                addresses: server.addresses,
                mbps,
              });
              yield* block(container, server.addresses);
              for (const address of server.addresses)
                known.set(address, now + Duration.toMillis(REMEMBER_FOR));
              last = { mbps, addresses: server.addresses };
              measureFrom = now + Duration.toMillis(SWITCH_PAUSE);
              if (++switches >= MAX_SWITCHES) return;
            }
          }
          yield* Effect.sleep(POLL);
        }
      }),
    );

  /** Вызывать, только когда загрузка стоит: рвутся все соединения с веб-серверами. */
  const resetConnections = (
    jobId: string,
    container: string,
  ): Effect.Effect<void> =>
    Effect.logWarning("Download stands still, resetting connections", {
      jobId,
    }).pipe(
      Effect.andThen(
        bestEffort(
          jobId,
          runHelper(resetSpec(config, container), Effect.void).pipe(
            Effect.provideService(DockerClient, docker),
          ),
        ),
      ),
    );

  return { avoidKnown, guard, resetConnections };
};
