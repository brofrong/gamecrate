// Клиент Docker Engine API (v1.47) поверх unix-сокета: `fetch(url, { unix })` Bun,
// для больших ответов — `node:http`.
import { get } from "node:http";
import { Context, Duration, Effect, Layer, Schema, Stream } from "effect";
import { AgentConfig } from "./config";

/** Docker 25+ (минимум API 1.44) эту версию поддерживает. */
export const DOCKER_API_VERSION = "v1.47";

/** Таймаут одного запроса к dockerd (у `stop` — плюс время остановки). */
const REQUEST_TIMEOUT = Duration.seconds(60);

/** Нет `status` — сокет недоступен или таймаут. */
export class DockerError extends Schema.TaggedError<DockerError>()(
  "DockerError",
  {
    operation: Schema.String,
    status: Schema.optional(Schema.Number),
    message: Schema.String,
  },
) {}

/** Контейнера больше нет (или он остановлен): exec отвечает 404/409. */
export const isGone = (error: DockerError) =>
  error.status === 404 || error.status === 409;

export interface VolumeMount {
  readonly volume: string;
  readonly target: string;
  readonly readOnly?: boolean;
}

export interface ContainerSpec {
  readonly name: string;
  readonly image: string;
  readonly env: Readonly<Record<string, string>>;
  readonly labels: Readonly<Record<string, string>>;
  /** Имя сети; `container:<имя>` — сеть этого контейнера. */
  readonly network: string;
  /** Публикуются наружу 1:1. */
  readonly udpPorts: ReadonlyArray<number>;
  /** `источник:цель[:ro]`. */
  readonly binds: ReadonlyArray<string>;
  /** Тома могут быть вложены один в другой. */
  readonly mounts: ReadonlyArray<VolumeMount>;
  readonly runtime: string;
  readonly gpus: boolean;
  readonly shmSizeBytes: number;
  readonly securityOpt: ReadonlyArray<string>;
  /** Права сверх набора Docker по умолчанию. */
  readonly capAdd?: ReadonlyArray<string>;
  /** Точка монтирования → опции (`mode=1777,size=64k`). */
  readonly tmpfs: Readonly<Record<string, string>>;
  /** Нет — entrypoint образа. */
  readonly entrypoint?: ReadonlyArray<string>;
  /** Нет — `CMD` образа. */
  readonly cmd?: ReadonlyArray<string>;
  /** Нет — `USER` образа. */
  readonly user?: string;
}

/**
 * Том `local` с драйвером overlay: `upper`/`work` должны существовать заранее и
 * лежать на одной ФС; монтирует его сам dockerd (sudo не нужен).
 */
export interface OverlayVolumeSpec {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly overlay: {
    /** Верхний первым. */
    readonly lower: ReadonlyArray<string>;
    readonly upper: string;
    readonly work: string;
    /**
     * Опция `volatile`: без fsync (copy-up рантайма pressure-vessel — секунды,
     * а не минута). Только для одноразовых слоёв: после сбоя хоста upper может
     * быть битым, а после размонтирования ядро оставляет `<work>/work/incompat`
     * — пока она есть, том повторно не смонтировать.
     */
    readonly volatile: boolean;
    /**
     * Опция `metacopy=on`: copy-up только метаданных при `chmod`, жёсткой ссылке
     * и т. п. (pressure-vessel на каждом старте «копирует» рантайм ~680 МБ
     * жёсткими ссылками, Proton снимает права записи с ~1700 файлов — без неё
     * это полные копии в upper). В upper тогда лежат файлы без данных (данные —
     * в lower): только для слоёв, чей upper читается лишь через overlay, не для
     * apps установщика (его upper переносится в библиотеку).
     */
    readonly metacopy: boolean;
  };
}

export interface VolumeInfo {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
}

export interface ContainerInfo {
  /** Имя без ведущего `/`. */
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly running: boolean;
  /**
   * `KEY=VALUE`, с которыми контейнер создан: переусыновление берёт отсюда
   * пароль сессии. Есть только у `inspect`; у `listByLabel` поля нет вовсе
   * (список `Config.Env` не отдаёт), и это не пустое окружение.
   */
  readonly env?: ReadonlyArray<string>;
}

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
}

/**
 * Снимок `docker stats` контейнера: `memoryBytes` — память без страничного кэша
 * (`usage − inactive_file`), `cpuNanos` — CPU контейнера с его старта,
 * `systemNanos` — CPU хоста (все ядра), `onlineCpus` — ядер на хосте. Загрузка
 * в ядрах — разность двух снимков: `Δcpu / Δsystem × onlineCpus`.
 */
export interface ContainerStats {
  readonly memoryBytes: number;
  readonly cpuNanos: number;
  readonly systemNanos: number;
  readonly onlineCpus: number;
}

/** Для долгих шагов (упаковка и выгрузка профиля): свой таймаут запроса. */
export interface RequestOptions {
  readonly timeout?: Duration.Input;
}

/**
 * `at` — RFC3339Nano от dockerd; пустая — строка пришла без метки (при
 * `timestamps=1` не должно случаться, но поток из-за этого не падает).
 */
export interface DockerLogLine {
  readonly stream: "stdout" | "stderr";
  readonly at: string;
  readonly text: string;
}

export interface LogLinesOptions {
  readonly follow: boolean;
  /** Unix-секунды, можно с дробью. */
  readonly since?: number;
  readonly until?: number;
  readonly tail?: number;
}

export interface DockerClientShape {
  readonly create: (spec: ContainerSpec) => Effect.Effect<string, DockerError>;
  /** Уже запущен — успех. */
  readonly start: (name: string) => Effect.Effect<void, DockerError>;
  /** Старт не удался — созданный контейнер удаляется. */
  readonly createAndStart: (
    spec: ContainerSpec,
  ) => Effect.Effect<string, DockerError>;
  /** Ждёт выхода до 10 мин; возвращает код выхода. */
  readonly wait: (name: string) => Effect.Effect<number, DockerError>;
  /** Уже остановлен или нет такого — успех. */
  readonly stop: (
    name: string,
    timeoutSec: number,
  ) => Effect.Effect<void, DockerError>;
  /** Тома не трогает; нет такого — успех. */
  readonly remove: (name: string) => Effect.Effect<void, DockerError>;
  /** Без TTY, stderr отбрасывается. `timeout` по умолчанию 60 с. */
  readonly exec: (
    name: string,
    cmd: ReadonlyArray<string>,
    options?: RequestOptions,
  ) => Effect.Effect<ExecResult, DockerError>;
  /** stdout и stderr вперемешку, в порядке записи. */
  readonly logs: (name: string) => Effect.Effect<string, DockerError>;
  /** Нет такого — `undefined`. */
  readonly inspect: (
    name: string,
  ) => Effect.Effect<ContainerInfo | undefined, DockerError>;
  /** Включая остановленные. */
  readonly listByLabel: (
    label: string,
  ) => Effect.Effect<ReadonlyArray<ContainerInfo>, DockerError>;
  readonly createVolume: (
    spec: OverlayVolumeSpec,
  ) => Effect.Effect<void, DockerError>;
  /** Нет такого — успех; используется контейнером — ошибка 409. */
  readonly removeVolume: (name: string) => Effect.Effect<void, DockerError>;
  readonly volumeExists: (name: string) => Effect.Effect<boolean, DockerError>;
  readonly listVolumes: (
    label: string,
  ) => Effect.Effect<ReadonlyArray<VolumeInfo>, DockerError>;
  /**
   * Работает и в созданном, ещё не запущенном контейнере. Владелец файлов — из
   * заголовков tar; недостающих родителей записей Docker создаёт от root.
   */
  readonly putArchive: (
    name: string,
    path: string,
    tar: Uint8Array,
  ) => Effect.Effect<void, DockerError>;
  /** Работает и в остановленном контейнере. */
  readonly getArchive: (
    name: string,
    path: string,
    options?: RequestOptions,
  ) => Effect.Effect<Uint8Array, DockerError>;
  /** Размер в байтах из `X-Docker-Container-Path-Stat`, без выгрузки; работает и в остановленном контейнере. */
  readonly archiveSize: (
    name: string,
    path: string,
  ) => Effect.Effect<number, DockerError>;
  /**
   * `one-shot` не ждёт второго цикла сбора dockerd (~1–2 с), поэтому дельту
   * CPU считает вызывающий по двум снимкам.
   */
  readonly stats: (name: string) => Effect.Effect<ContainerStats, DockerError>;
  /** PID в пространстве хоста. */
  readonly top: (
    name: string,
  ) => Effect.Effect<ReadonlyArray<number>, DockerError>;
  /** Нет контейнера (404) — пустой поток. */
  readonly logLines: (
    name: string,
    opts: LogLinesOptions,
  ) => Stream.Stream<DockerLogLine, DockerError>;
}

export const createBody = (spec: ContainerSpec) => {
  const ports = spec.udpPorts.map((port) => [`${port}/udp`, port] as const);
  return {
    Image: spec.image,
    Env: Object.entries(spec.env).map(([key, value]) => `${key}=${value}`),
    Labels: spec.labels,
    ExposedPorts: Object.fromEntries(ports.map(([key]) => [key, {}])),
    HostConfig: {
      Runtime: spec.runtime,
      DeviceRequests: spec.gpus
        ? [{ Driver: "", Count: -1, Capabilities: [["gpu"]] }]
        : [],
      ShmSize: spec.shmSizeBytes,
      Binds: spec.binds,
      Mounts: spec.mounts.map((mount) => ({
        Type: "volume",
        Source: mount.volume,
        Target: mount.target,
        ReadOnly: mount.readOnly ?? false,
        // Тома не наполняются содержимым образа: старый cg-home-* только
        // читается, overlay-тома — клиент Steam и библиотека.
        VolumeOptions: { NoCopy: true },
      })),
      PortBindings: Object.fromEntries(
        ports.map(([key, port]) => [
          key,
          [{ HostIp: "", HostPort: String(port) }],
        ]),
      ),
      NetworkMode: spec.network,
      RestartPolicy: { Name: "no" },
      SecurityOpt: spec.securityOpt,
      ...(spec.capAdd === undefined ? {} : { CapAdd: spec.capAdd }),
      Tmpfs: spec.tmpfs,
    },
    // У чужой сети своих настроек нет: Docker отвергает для неё EndpointsConfig.
    ...(spec.network.startsWith("container:")
      ? {}
      : { NetworkingConfig: { EndpointsConfig: { [spec.network]: {} } } }),
    ...(spec.entrypoint === undefined ? {} : { Entrypoint: spec.entrypoint }),
    ...(spec.cmd === undefined ? {} : { Cmd: spec.cmd }),
    ...(spec.user === undefined ? {} : { User: spec.user }),
  };
};

export const volumeBody = (spec: OverlayVolumeSpec) => ({
  Name: spec.name,
  Driver: "local",
  DriverOpts: {
    type: "overlay",
    device: "overlay",
    o: `lowerdir=${spec.overlay.lower.join(":")},upperdir=${spec.overlay.upper},workdir=${spec.overlay.work}${spec.overlay.volatile ? ",volatile" : ""}${spec.overlay.metacopy ? ",metacopy=on" : ""}`,
  },
  Labels: spec.labels,
});

/**
 * Кадры без TTY: `[поток, 0, 0, 0, длина u32 BE] + данные`, поток 1 — stdout,
 * 2 — stderr. Не похоже на кадры (TTY) — весь поток считается stdout.
 */
export const demux = (bytes: Uint8Array) => {
  const decoder = new TextDecoder();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const stdout: Array<Uint8Array> = [];
  const all: Array<Uint8Array> = [];
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    const stream = bytes[offset];
    if (stream !== 0 && stream !== 1 && stream !== 2) {
      const raw = decoder.decode(bytes);
      return { stdout: raw, combined: raw };
    }
    const size = view.getUint32(offset + 4);
    const chunk = bytes.subarray(offset + 8, offset + 8 + size);
    if (stream === 1) stdout.push(chunk);
    all.push(chunk);
    offset += 8 + size;
  }
  const text = (chunks: Array<Uint8Array>) =>
    chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join("") +
    decoder.decode();
  return { stdout: text(stdout), combined: text(all) };
};

type StreamNo = 1 | 2;
const streamName = (streamNo: StreamNo): "stdout" | "stderr" =>
  streamNo === 1 ? "stdout" : "stderr";

/** С `timestamps=1` dockerd ставит перед строкой `<RFC3339Nano><пробел>`. */
const timestampPrefixRe = /^(\S+)[ \t]/;
const parseLogLine = (
  streamNo: StreamNo,
  raw: string,
): DockerLogLine | undefined => {
  if (raw.length === 0) return undefined;
  const match = timestampPrefixRe.exec(raw);
  return match === null
    ? { stream: streamName(streamNo), at: "", text: raw }
    : {
        stream: streamName(streamNo),
        at: match[1] ?? "",
        text: raw.slice(match[0].length),
      };
};

/**
 * Свой `TextDecoder` на поток: кадр может разрезать многобайтовый UTF-8 символ,
 * и декодер с `{ stream: true }` копит его байты до следующего кадра, а не
 * превращает в U+FFFD.
 */
interface DemuxState {
  readonly buffer: Uint8Array;
  readonly partial: Readonly<Record<StreamNo, string>>;
  readonly decoders: Readonly<Record<StreamNo, TextDecoder>>;
}
/** Свежие декодеры на каждую подписку: параллельные потоки логов не должны делить декодер. */
const emptyDemuxState = (): DemuxState => ({
  buffer: new Uint8Array(0),
  partial: { 1: "", 2: "" },
  decoders: { 1: new TextDecoder(), 2: new TextDecoder() },
});

const concatBytes = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
};

const splitLines = (
  streamNo: StreamNo,
  partial: string,
  text: string,
): readonly [tail: string, lines: ReadonlyArray<DockerLogLine>] => {
  const parts = (partial + text).split("\n");
  const tail = parts.pop() ?? "";
  const lines: Array<DockerLogLine> = [];
  for (const raw of parts) {
    const line = parseLogLine(streamNo, raw);
    if (line !== undefined) lines.push(line);
  }
  return [tail, lines];
};

/**
 * Неполный кадр ждёт в `buffer` следующего куска. Байт потока не 1/2 означает
 * TTY; у контейнеров агента TTY нет, и остаток буфера не разбирается.
 */
export const demuxStep = (
  state: DemuxState,
  chunk: Uint8Array,
): readonly [DemuxState, ReadonlyArray<DockerLogLine>] => {
  const buffer = concatBytes(state.buffer, chunk);
  const view = new DataView(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  );
  let offset = 0;
  let partial1 = state.partial[1];
  let partial2 = state.partial[2];
  const lines: Array<DockerLogLine> = [];
  while (offset + 8 <= buffer.length) {
    const streamByte = buffer[offset];
    if (streamByte !== 1 && streamByte !== 2) break;
    const size = view.getUint32(offset + 4);
    if (offset + 8 + size > buffer.length) break;
    const payload = buffer.subarray(offset + 8, offset + 8 + size);
    const text = state.decoders[streamByte].decode(payload, { stream: true });
    if (streamByte === 1) {
      const [tail, newLines] = splitLines(1, partial1, text);
      partial1 = tail;
      lines.push(...newLines);
    } else {
      const [tail, newLines] = splitLines(2, partial2, text);
      partial2 = tail;
      lines.push(...newLines);
    }
    offset += 8 + size;
  }
  return [
    {
      buffer: buffer.subarray(offset),
      partial: { 1: partial1, 2: partial2 },
      decoders: state.decoders,
    },
    lines,
  ];
};

/** В конце потока недописанные строки отдаются как есть. */
const flushDemuxPartial = (state: DemuxState): ReadonlyArray<DockerLogLine> => {
  const lines: Array<DockerLogLine> = [];
  const final1 = state.partial[1] + state.decoders[1].decode();
  const final2 = state.partial[2] + state.decoders[2].decode();
  const l1 = parseLogLine(1, final1);
  if (l1 !== undefined) lines.push(l1);
  const l2 = parseLogLine(2, final2);
  if (l2 !== undefined) lines.push(l2);
  return lines;
};

const parseDockerTs = (
  ts: string,
): readonly [seconds: number, nanos: number] => {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/.exec(ts);
  if (match === null) return [0, 0];
  const seconds = Date.parse(`${match[1]}Z`) / 1000;
  const frac = (match[2] ?? "").padEnd(9, "0").slice(0, 9);
  return [seconds, Number(frac)];
};

/**
 * Сравнивает по числу, а не по строке: Go отдаёт RFC3339Nano с разным числом
 * дробных знаков, и сравнение строк ошибается.
 */
export const compareDockerTs = (a: string, b: string): number => {
  const [aSec, aNanos] = parseDockerTs(a);
  const [bSec, bNanos] = parseDockerTs(b);
  return aSec !== bSec ? aSec - bSec : aNanos - bNanos;
};

const ContainerList = Schema.Array(
  Schema.Struct({
    Names: Schema.Array(Schema.String),
    Labels: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
    State: Schema.String,
  }),
);
const IdResponse = Schema.Struct({ Id: Schema.String });
const ContainerInspect = Schema.Struct({
  Name: Schema.String,
  Config: Schema.Struct({
    Labels: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
    // Ключа может не быть вовсе, а не только `null`.
    Env: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  }),
  State: Schema.Struct({ Running: Schema.Boolean }),
});
const ExecInspect = Schema.Struct({ ExitCode: Schema.NullOr(Schema.Number) });
const WaitResponse = Schema.Struct({ StatusCode: Schema.Number });
const VolumeList = Schema.Struct({
  Volumes: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        Name: Schema.String,
        Labels: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
      }),
    ),
  ),
});

const StatsResponse = Schema.Struct({
  memory_stats: Schema.Struct({
    usage: Schema.optional(Schema.Number),
    stats: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  }),
  cpu_stats: Schema.Struct({
    cpu_usage: Schema.Struct({
      total_usage: Schema.Number,
      percpu_usage: Schema.optional(Schema.NullOr(Schema.Array(Schema.Number))),
    }),
    system_cpu_usage: Schema.optional(Schema.Number),
    online_cpus: Schema.optional(Schema.Number),
  }),
});
const TopResponse = Schema.Struct({
  Titles: Schema.Array(Schema.String),
  Processes: Schema.NullOr(Schema.Array(Schema.Array(Schema.String))),
});

/** Выход контейнера-помощника. */
const WAIT_TIMEOUT = Duration.minutes(10);

interface DockerResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly bytes: Uint8Array;
}

/**
 * Для больших ответов: `fetch` в Bun отдаёт тело из unix-сокета кусками по 16 КиБ, и профиль в
 * 450 МБ читался бы почти 10 с вместо 0,4 с.
 */
const download = (socketPath: string, path: string, signal: AbortSignal) =>
  new Promise<DockerResponse>((resolve, reject) => {
    get(
      { socketPath, path, headers: { host: "docker" }, signal },
      (response) => {
        const chunks: Array<Uint8Array> = [];
        response.on("data", (chunk: Uint8Array) => chunks.push(chunk));
        response.on("error", reject);
        // `end` бывает и у оборванного ответа.
        response.on("close", () => {
          if (!response.complete)
            return reject(new Error("connection closed before the end"));
          const { buffer, byteOffset, byteLength } = Buffer.concat(chunks);
          resolve({
            status: response.statusCode ?? 0,
            headers: new Headers(),
            bytes: new Uint8Array(buffer, byteOffset, byteLength),
          });
        });
      },
    ).on("error", reject);
  });

export const make = (socketPath: string): DockerClientShape => {
  const request = (
    operation: string,
    method: "GET" | "HEAD" | "POST" | "PUT" | "DELETE",
    path: string,
    options: {
      readonly body?: unknown;
      readonly tar?: Uint8Array;
      readonly ok?: ReadonlyArray<number>;
      readonly timeout?: Duration.Input | undefined;
      /** Только `GET`; заголовков в ответе нет. */
      readonly large?: boolean;
    } = {},
  ) =>
    Effect.tryPromise({
      try: async (signal): Promise<DockerResponse> => {
        const target = `/${DOCKER_API_VERSION}${path}`;
        if (options.large === true)
          return await download(socketPath, target, signal);
        const response = await fetch(`http://docker${target}`, {
          unix: socketPath,
          // Редирект — значит, отвечает не наш dockerd: не следовать.
          redirect: "error",
          // Свой предел у fetch в Bun — 5 минут: он обрывал бы долгий `wait`.
          timeout: false,
          method,
          signal,
          ...(options.tar !== undefined
            ? {
                headers: { "content-type": "application/x-tar" },
                // Копия на ArrayBuffer: BodyInit не принимает SharedArrayBuffer.
                body: new Uint8Array(options.tar),
              }
            : options.body === undefined
              ? {}
              : {
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(options.body),
                }),
        });
        const bytes = new Uint8Array(await response.arrayBuffer());
        return { status: response.status, headers: response.headers, bytes };
      },
      catch: (cause) =>
        new DockerError({
          operation,
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: options.timeout ?? REQUEST_TIMEOUT,
        orElse: () =>
          Effect.fail(new DockerError({ operation, message: "timeout" })),
      }),
      Effect.flatMap(({ status, headers, bytes }) => {
        const ok = options.ok ?? [200, 201, 204];
        if (ok.includes(status))
          return Effect.succeed({ status, headers, bytes });
        const text = new TextDecoder().decode(bytes);
        let message = text.trim();
        try {
          const parsed: unknown = JSON.parse(text);
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            "message" in parsed &&
            typeof parsed.message === "string"
          )
            message = parsed.message;
        } catch {
          // Не JSON — остаётся текст ответа.
        }
        return Effect.fail(
          new DockerError({
            operation,
            status,
            message: message || `HTTP ${status}`,
          }),
        );
      }),
    );

  const json =
    <S extends Schema.Top & { readonly DecodingServices: never }>(
      operation: string,
      schema: S,
    ) =>
    ({ bytes }: { readonly bytes: Uint8Array }) =>
      Effect.try({
        try: () => JSON.parse(new TextDecoder().decode(bytes)) as unknown,
        catch: () =>
          new DockerError({ operation, message: "invalid JSON from dockerd" }),
      }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(schema)),
        Effect.mapError((error) =>
          error instanceof DockerError
            ? error
            : new DockerError({ operation, message: String(error) }),
        ),
      );

  const containerPath = (name: string) =>
    `/containers/${encodeURIComponent(name)}`;

  const remove: DockerClientShape["remove"] = (name) =>
    request("remove", "DELETE", `${containerPath(name)}?force=true`, {
      ok: [200, 204, 404],
    }).pipe(Effect.asVoid);

  const create: DockerClientShape["create"] = (spec) =>
    request(
      "create",
      "POST",
      `/containers/create?name=${encodeURIComponent(spec.name)}`,
      { body: createBody(spec) },
    ).pipe(
      Effect.flatMap(json("create", IdResponse)),
      Effect.map(({ Id }) => Id),
    );

  const start: DockerClientShape["start"] = (name) =>
    request("start", "POST", `${containerPath(name)}/start`, {
      ok: [204, 304],
    }).pipe(Effect.asVoid);

  const volumePath = (name: string) => `/volumes/${encodeURIComponent(name)}`;
  const archivePath = (name: string, path: string) =>
    `${containerPath(name)}/archive?path=${encodeURIComponent(path)}`;

  return {
    create,
    start,

    createAndStart: (spec) =>
      Effect.gen(function* () {
        const id = yield* create(spec);
        yield* start(id).pipe(
          Effect.tapError(() => remove(id).pipe(Effect.ignore)),
        );
        return id;
      }),

    wait: (name) =>
      request("wait", "POST", `${containerPath(name)}/wait`, {
        ok: [200],
        timeout: WAIT_TIMEOUT,
      }).pipe(
        Effect.flatMap(json("wait", WaitResponse)),
        Effect.map(({ StatusCode }) => StatusCode),
      ),

    stop: (name, timeoutSec) =>
      request("stop", "POST", `${containerPath(name)}/stop?t=${timeoutSec}`, {
        ok: [204, 304, 404],
        timeout: Duration.sum(Duration.seconds(timeoutSec), REQUEST_TIMEOUT),
      }).pipe(Effect.asVoid),

    remove,

    exec: (name, cmd, options = {}) =>
      Effect.gen(function* () {
        const { Id } = yield* request(
          "exec",
          "POST",
          `${containerPath(name)}/exec`,
          { body: { AttachStdout: true, AttachStderr: true, Cmd: cmd } },
        ).pipe(Effect.flatMap(json("exec", IdResponse)));
        const execPath = `/exec/${encodeURIComponent(Id)}`;
        const { bytes } = yield* request("exec", "POST", `${execPath}/start`, {
          body: { Detach: false, Tty: false },
          ok: [200],
          timeout: options.timeout,
        });
        const { ExitCode } = yield* request(
          "exec",
          "GET",
          `${execPath}/json`,
        ).pipe(Effect.flatMap(json("exec", ExecInspect)));
        return { exitCode: ExitCode ?? -1, stdout: demux(bytes).stdout };
      }),

    logs: (name) =>
      request(
        "logs",
        "GET",
        `${containerPath(name)}/logs?stdout=true&stderr=true`,
        { ok: [200] },
      ).pipe(Effect.map(({ bytes }) => demux(bytes).combined)),

    // Свой fetch вместо `request`: тело читается потоком, а не целиком, и
    // follow держит соединение сколько нужно. Таймаут снаружи, в `tails.ts#finish`.
    logLines: (name, opts) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const params = new URLSearchParams({
            stdout: "1",
            stderr: "1",
            timestamps: "1",
          });
          if (opts.follow) params.set("follow", "1");
          if (opts.since !== undefined) params.set("since", String(opts.since));
          if (opts.until !== undefined) params.set("until", String(opts.until));
          if (opts.tail !== undefined) params.set("tail", String(opts.tail));
          const response = yield* Effect.tryPromise({
            try: (signal) =>
              fetch(
                `http://docker/${DOCKER_API_VERSION}${containerPath(name)}/logs?${params}`,
                {
                  unix: socketPath,
                  redirect: "error",
                  timeout: false,
                  method: "GET",
                  signal,
                },
              ),
            catch: (cause) =>
              new DockerError({
                operation: "logLines",
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          });
          if (response.status === 404) return Stream.empty;
          if (!response.ok) {
            const text = yield* Effect.promise(() => response.text());
            return Stream.fail(
              new DockerError({
                operation: "logLines",
                status: response.status,
                message: text.trim() || `HTTP ${response.status}`,
              }),
            );
          }
          const body = response.body;
          if (body === null) return Stream.empty;
          return Stream.fromReadableStream({
            evaluate: () => body,
            onError: (cause) =>
              new DockerError({
                operation: "logLines",
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          }).pipe(
            Stream.mapAccum(emptyDemuxState, demuxStep, {
              onHalt: flushDemuxPartial,
            }),
          );
        }),
      ),

    inspect: (name) =>
      request("inspect", "GET", `${containerPath(name)}/json`, {
        ok: [200, 404],
      }).pipe(
        Effect.flatMap((response) =>
          response.status === 404
            ? Effect.succeed(undefined)
            : json(
                "inspect",
                ContainerInspect,
              )(response).pipe(
                Effect.map((container) => ({
                  name: container.Name.replace(/^\//, ""),
                  labels: container.Config.Labels ?? {},
                  running: container.State.Running,
                  env: container.Config.Env ?? [],
                })),
              ),
        ),
      ),

    listByLabel: (label) =>
      request(
        "list",
        "GET",
        `/containers/json?all=true&filters=${encodeURIComponent(
          JSON.stringify({ label: [label] }),
        )}`,
        { ok: [200] },
      ).pipe(
        Effect.flatMap(json("list", ContainerList)),
        Effect.map((containers) =>
          containers.map((container) => ({
            name: (container.Names[0] ?? "").replace(/^\//, ""),
            labels: container.Labels ?? {},
            running: container.State === "running",
            // Список не отдаёт `Config.Env`, поэтому `env` не заполняется.
          })),
        ),
      ),

    createVolume: (spec) =>
      request("createVolume", "POST", "/volumes/create", {
        body: volumeBody(spec),
      }).pipe(Effect.asVoid),

    removeVolume: (name) =>
      request("removeVolume", "DELETE", volumePath(name), {
        ok: [204, 404],
      }).pipe(Effect.asVoid),

    volumeExists: (name) =>
      request("volumeExists", "GET", volumePath(name), {
        ok: [200, 404],
      }).pipe(Effect.map(({ status }) => status === 200)),

    listVolumes: (label) =>
      request(
        "listVolumes",
        "GET",
        `/volumes?filters=${encodeURIComponent(JSON.stringify({ label: [label] }))}`,
        { ok: [200] },
      ).pipe(
        Effect.flatMap(json("listVolumes", VolumeList)),
        Effect.map(({ Volumes }) =>
          (Volumes ?? []).map((volume) => ({
            name: volume.Name,
            labels: volume.Labels ?? {},
          })),
        ),
      ),

    putArchive: (name, path, tar) =>
      request("putArchive", "PUT", archivePath(name, path), {
        tar,
        ok: [200],
      }).pipe(Effect.asVoid),

    getArchive: (name, path, options = {}) =>
      request("getArchive", "GET", archivePath(name, path), {
        ok: [200],
        timeout: options.timeout,
        large: true,
      }).pipe(Effect.map(({ bytes }) => bytes)),

    archiveSize: (name, path) =>
      request("archiveSize", "HEAD", archivePath(name, path), {
        ok: [200],
      }).pipe(
        Effect.flatMap(({ headers }) =>
          Effect.try({
            try: () => {
              const header = headers.get("x-docker-container-path-stat");
              if (header === null) throw new Error("no path stat header");
              const stat: unknown = JSON.parse(
                Buffer.from(header, "base64").toString("utf8"),
              );
              const size =
                typeof stat === "object" && stat !== null && "size" in stat
                  ? stat.size
                  : undefined;
              if (typeof size !== "number" || !Number.isSafeInteger(size))
                throw new Error("no size in path stat");
              return size;
            },
            catch: (cause) =>
              new DockerError({
                operation: "archiveSize",
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          }),
        ),
      ),

    stats: (name) =>
      request(
        "stats",
        "GET",
        `${containerPath(name)}/stats?stream=false&one-shot=true`,
        { ok: [200] },
      ).pipe(
        Effect.flatMap(json("stats", StatsResponse)),
        Effect.flatMap(({ memory_stats: memory, cpu_stats: cpu }) => {
          // Остановленный контейнер отдаёт пустые поля — замера нет.
          if (memory.usage === undefined || cpu.system_cpu_usage === undefined)
            return Effect.fail(
              new DockerError({
                operation: "stats",
                message: "no stats (container not running)",
              }),
            );
          // cgroup v2 — `inactive_file`, v1 — `total_inactive_file`.
          const inactive =
            memory.stats?.["inactive_file"] ??
            memory.stats?.["total_inactive_file"] ??
            0;
          return Effect.succeed({
            memoryBytes: Math.max(0, memory.usage - inactive),
            cpuNanos: cpu.cpu_usage.total_usage,
            systemNanos: cpu.system_cpu_usage,
            // У старых dockerd нет `online_cpus`: тогда длина `percpu_usage`, как велит API.
            onlineCpus:
              cpu.online_cpus ?? cpu.cpu_usage.percpu_usage?.length ?? 1,
          });
        }),
      ),

    top: (name) =>
      request("top", "GET", `${containerPath(name)}/top`, { ok: [200] }).pipe(
        Effect.flatMap(json("top", TopResponse)),
        Effect.map(({ Titles, Processes }) => {
          const column = Titles.indexOf("PID");
          if (column === -1) return [];
          return (Processes ?? [])
            .map((row) => Number(row[column]))
            .filter((pid) => Number.isSafeInteger(pid) && pid > 0);
        }),
      ),
  };
};

export class DockerClient extends Context.Service<
  DockerClient,
  DockerClientShape
>()("@cg/agent/DockerClient") {
  static readonly make = make;
  static readonly layer: Layer.Layer<DockerClient, never, AgentConfig> =
    Layer.effect(
      DockerClient,
      AgentConfig.useSync((config) => make(config.dockerSocket)),
    );
}
