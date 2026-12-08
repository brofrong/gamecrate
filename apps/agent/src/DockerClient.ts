// Клиент Docker Engine API (v1.47) поверх unix-сокета: `fetch(url, { unix })` Bun.
// Только то, что нужно агенту: контейнеры сессий и помощников, exec, логи,
// список по метке, overlay-тома, архивы файлов контейнера (профиль), статистика
// и процессы контейнера сессии (замеры ресурсов игры).
import { Context, Duration, Effect, Layer, Schema, Stream } from "effect";
import { AgentConfig } from "./config";

/** Версия API в пути запросов. Docker 25+ (минимум API 1.44) её поддерживает. */
export const DOCKER_API_VERSION = "v1.47";

/** Таймаут одного запроса к dockerd (у `stop` — плюс время остановки). */
const REQUEST_TIMEOUT = Duration.seconds(60);

/**
 * Ошибка Docker API. `status` — HTTP-статус ответа dockerd (нет — сокет
 * недоступен или таймаут); `message` — текст ошибки dockerd.
 */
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

/** Именованный том в контейнере (`HostConfig.Mounts`, `Type: volume`). */
export interface VolumeMount {
  readonly volume: string;
  readonly target: string;
  readonly readOnly?: boolean;
}

/** Что создаёт `create` (переводится в тело `POST /containers/create`). */
export interface ContainerSpec {
  readonly name: string;
  readonly image: string;
  readonly env: Readonly<Record<string, string>>;
  readonly labels: Readonly<Record<string, string>>;
  /** Docker-сеть (`NetworkMode` + единственный endpoint). */
  readonly network: string;
  /** UDP-порты, публикуемые наружу 1:1 (`-p P:P/udp`). */
  readonly udpPorts: ReadonlyArray<number>;
  /** `-v`: bind-монты, `источник:цель[:ro]`. */
  readonly binds: ReadonlyArray<string>;
  /** `--mount type=volume`: именованные тома (в т.ч. вложенные один в другой). */
  readonly mounts: ReadonlyArray<VolumeMount>;
  /** `--runtime`. */
  readonly runtime: string;
  /** `--gpus all`. */
  readonly gpus: boolean;
  readonly shmSizeBytes: number;
  /** `--security-opt`, напр. `no-new-privileges:true`. */
  readonly securityOpt: ReadonlyArray<string>;
  /** `--tmpfs`: точка монтирования → опции (`mode=1777,size=64k`). */
  readonly tmpfs: Readonly<Record<string, string>>;
  /** `--entrypoint` (нет — entrypoint образа). */
  readonly entrypoint?: ReadonlyArray<string>;
  /** Аргументы entrypoint (нет — `CMD` образа). */
  readonly cmd?: ReadonlyArray<string>;
  /** `--user` (нет — `USER` образа). */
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
    readonly lower: string;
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
   * `KEY=VALUE` строки окружения контейнера, которым он был создан (итоговое
   * ревью, Important I3: переусыновление читает отсюда `PASSWD` сессии).
   * Только у результата `inspect` (API списка контейнеров `Config.Env` не
   * отдаёт, у `listByLabel` поля нет вовсе — не настоящее «пусто окружение»).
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
 * Строка журнала контейнера потоком (`logLines`, Task 6: хвосты для
 * `LogSink`) — после demux кадра и разбора префикса времени `timestamps=1`.
 * `at` — RFC3339Nano от dockerd; пустая строка — кадр пришёл без метки
 * времени (не должно случаться при `timestamps=1`, но парсер не роняет поток).
 */
export interface DockerLogLine {
  readonly stream: "stdout" | "stderr";
  readonly at: string;
  readonly text: string;
}

/** Параметры `logLines` — окно и режим чтения `GET …/logs`. */
export interface LogLinesOptions {
  readonly follow: boolean;
  /** Unix-секунды (можно с дробью) — `since`/`until` фильтра dockerd. */
  readonly since?: number;
  readonly until?: number;
  readonly tail?: number;
}

export interface DockerClientShape {
  /** Создать контейнер, не запуская; id контейнера. */
  readonly create: (spec: ContainerSpec) => Effect.Effect<string, DockerError>;
  /** Запустить созданный контейнер; уже запущен — успех. */
  readonly start: (name: string) => Effect.Effect<void, DockerError>;
  /** Создать и запустить контейнер; id контейнера. Старт не удался — созданный удаляется. */
  readonly createAndStart: (
    spec: ContainerSpec,
  ) => Effect.Effect<string, DockerError>;
  /** Дождаться выхода контейнера (до 10 мин); код выхода. */
  readonly wait: (name: string) => Effect.Effect<number, DockerError>;
  /** `docker stop -t`; уже остановлен или нет такого — успех. */
  readonly stop: (
    name: string,
    timeoutSec: number,
  ) => Effect.Effect<void, DockerError>;
  /** `docker rm -f` (тома не трогает); нет такого — успех. */
  readonly remove: (name: string) => Effect.Effect<void, DockerError>;
  /**
   * `docker exec` без TTY: код выхода и stdout (stderr отбрасывается).
   * `timeout` — сколько ждать завершения команды (по умолчанию 60 с).
   */
  readonly exec: (
    name: string,
    cmd: ReadonlyArray<string>,
    options?: RequestOptions,
  ) => Effect.Effect<ExecResult, DockerError>;
  /** `docker logs` целиком: stdout и stderr вперемешку, в порядке записи. */
  readonly logs: (name: string) => Effect.Effect<string, DockerError>;
  /** Контейнер по имени; нет такого — `undefined`. */
  readonly inspect: (
    name: string,
  ) => Effect.Effect<ContainerInfo | undefined, DockerError>;
  /** Все контейнеры (и остановленные) с меткой `label`. */
  readonly listByLabel: (
    label: string,
  ) => Effect.Effect<ReadonlyArray<ContainerInfo>, DockerError>;
  /** `POST /volumes/create`: overlay-том `local`. */
  readonly createVolume: (
    spec: OverlayVolumeSpec,
  ) => Effect.Effect<void, DockerError>;
  /** `docker volume rm`; нет такого — успех, используется контейнером — ошибка (409). */
  readonly removeVolume: (name: string) => Effect.Effect<void, DockerError>;
  readonly volumeExists: (name: string) => Effect.Effect<boolean, DockerError>;
  /** Тома с меткой `label`. */
  readonly listVolumes: (
    label: string,
  ) => Effect.Effect<ReadonlyArray<VolumeInfo>, DockerError>;
  /**
   * `PUT /containers/{id}/archive`: распаковать tar в каталог `path` контейнера
   * (можно в созданный, ещё не запущенный). Владелец файлов — из заголовков tar;
   * недостающих родителей записей Docker создаёт от root.
   */
  readonly putArchive: (
    name: string,
    path: string,
    tar: Uint8Array,
  ) => Effect.Effect<void, DockerError>;
  /** `GET /containers/{id}/archive`: tar с `path` (и в остановленном контейнере). */
  readonly getArchive: (
    name: string,
    path: string,
    options?: RequestOptions,
  ) => Effect.Effect<Uint8Array, DockerError>;
  /**
   * `HEAD /containers/{id}/archive`: размер файла `path` в байтах (заголовок
   * `X-Docker-Container-Path-Stat`), без выгрузки; и в остановленном контейнере.
   */
  readonly archiveSize: (
    name: string,
    path: string,
  ) => Effect.Effect<number, DockerError>;
  /**
   * `GET /containers/{id}/stats?stream=false&one-shot=true`: память и счётчики
   * CPU (см. `ContainerStats`); `one-shot` — без ожидания второго цикла сбора
   * dockerd (~1–2 с): дельту CPU считает вызывающий по двум снимкам.
   */
  readonly stats: (name: string) => Effect.Effect<ContainerStats, DockerError>;
  /** `GET /containers/{id}/top`: PID процессов контейнера в пространстве хоста. */
  readonly top: (
    name: string,
  ) => Effect.Effect<ReadonlyArray<number>, DockerError>;
  /**
   * `GET /containers/{id}/logs?stdout=1&stderr=1&timestamps=1` потоком —
   * хвосты (Task 6): demux кадров, строки с разбором временной метки, перенос
   * недописанной строки между кадрами. Нет контейнера (404) — пустой поток.
   */
  readonly logLines: (
    name: string,
    opts: LogLinesOptions,
  ) => Stream.Stream<DockerLogLine, DockerError>;
}

/** Тело `POST /containers/create` для спецификации. */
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
        // Наши тома никогда не наполняются содержимым образа: старый
        // cg-home-* только читается, overlay-тома — это клиент Steam и библиотека.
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
      Tmpfs: spec.tmpfs,
    },
    NetworkingConfig: { EndpointsConfig: { [spec.network]: {} } },
    ...(spec.entrypoint === undefined ? {} : { Entrypoint: spec.entrypoint }),
    ...(spec.cmd === undefined ? {} : { Cmd: spec.cmd }),
    ...(spec.user === undefined ? {} : { User: spec.user }),
  };
};

/** Тело `POST /volumes/create` для overlay-тома. */
export const volumeBody = (spec: OverlayVolumeSpec) => ({
  Name: spec.name,
  Driver: "local",
  DriverOpts: {
    type: "overlay",
    device: "overlay",
    o: `lowerdir=${spec.overlay.lower},upperdir=${spec.overlay.upper},workdir=${spec.overlay.work}${spec.overlay.volatile ? ",volatile" : ""}${spec.overlay.metacopy ? ",metacopy=on" : ""}`,
  },
  Labels: spec.labels,
});

/**
 * Разбор мультиплексированного потока Docker (exec/logs без TTY): кадры
 * `[поток, 0, 0, 0, длина u32 BE] + данные`, поток 1 — stdout, 2 — stderr.
 * Не похоже на кадры (TTY) — весь поток считается stdout.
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

/** Номер потока в кадре demux: 1 — stdout, 2 — stderr. */
type StreamNo = 1 | 2;
const streamName = (streamNo: StreamNo): "stdout" | "stderr" =>
  streamNo === 1 ? "stdout" : "stderr";

/**
 * Разбор строки `logLines` после снятия кадра: dockerd (`timestamps=1`)
 * ставит перед каждой строкой `<RFC3339Nano метка><пробел>`. Нет метки (не
 * должно случаться) — вся строка идёт в `text`, `at` пустая. Пустая строка
 * (нет и метки, и текста) — не строка, `undefined`.
 */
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
 * Накопленное между вызовами `demuxStep`: недочитанный хвост кадра,
 * недописанная строка на поток и свой `TextDecoder` на поток — кадр может
 * разрезать многобайтовый UTF-8 символ посередине, декодер должен копить его
 * байты между вызовами (`{ stream: true }`), а не терять их.
 */
interface DemuxState {
  readonly buffer: Uint8Array;
  readonly partial: Readonly<Record<StreamNo, string>>;
  readonly decoders: Readonly<Record<StreamNo, TextDecoder>>;
}
/** Фабрика начального состояния: свежие декодеры на каждую подписку, чтобы параллельные потоки логов не делили декодер. */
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

/** Хвост на поток разбить по `\n`: завершённые строки — разобрать, последний (возможно пустой) кусок — новый partial. */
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
 * Шаг `Stream.mapAccum` для `logLines`: снимает из накопленного буфера все
 * целиком пришедшие кадры (кадр не целиком — остаток ждёт в `buffer` со
 * следующим кусочком), делит payload каждого на строки. Байт потока кадра не
 * 1/2 (TTY, без демультиплексирования) — не наш случай (контейнеры агента
 * без TTY), остаток буфера дальше не разбирается.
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
    // `{ stream: true }` — хвост многобайтового символа на границе кадра
    // остаётся в декодере до следующего вызова, а не превращается в U+FFFD.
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

/** `onHalt` для `Stream.mapAccum`: конец потока — сбросить декодеры (на случай незавершённого символа) и отдать недописанные строки как есть. */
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

/** Разбор RFC3339Nano в (секунды, наносекунды) — некорректная строка → (0, 0). */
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
 * Сравнение временных меток dockerd (RFC3339Nano) по (секунды, наносекунды),
 * не по строке: Go может отдавать разное число дробных знаков, обычное
 * сравнение строк в этом случае ошибается.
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
    // Опционально: старые тестовые фикстуры (и в принципе API) могут не
    // прислать ключ вовсе, а не только `null`.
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

/** Сколько ждать выхода контейнера-помощника (`wait`). */
const WAIT_TIMEOUT = Duration.minutes(10);

/** Клиент Docker API на unix-сокете `socketPath`. */
export const make = (socketPath: string): DockerClientShape => {
  /**
   * Запрос к dockerd. Статусы из `ok` — успех (тело), прочие — `DockerError`
   * с `message` из JSON-ответа dockerd.
   */
  const request = (
    operation: string,
    method: "GET" | "HEAD" | "POST" | "PUT" | "DELETE",
    path: string,
    options: {
      readonly body?: unknown;
      /** Тело-tar (`application/x-tar`) вместо JSON. */
      readonly tar?: Uint8Array;
      readonly ok?: ReadonlyArray<number>;
      readonly timeout?: Duration.Input | undefined;
    } = {},
  ) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(
          `http://docker/${DOCKER_API_VERSION}${path}`,
          {
            unix: socketPath,
            // Ответ dockerd с редиректом — не наш dockerd: никуда не идти.
            redirect: "error",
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
          },
        );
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
          // Не JSON — в message остаётся текст ответа как есть.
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

    // Потоковый вариант (Task 6, хвосты): свой fetch вместо `request` — тело
    // читается постепенно (`response.body`), а не целиком в память, follow
    // держит соединение открытым сколько нужно вызывающему (таймаут — не
    // здесь, а снаружи, в `tails.ts#finish`).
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
                { unix: socketPath, redirect: "error", method: "GET", signal },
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
            // Список контейнеров не отдаёт `Config.Env` — только `inspect`
            // (поле опционально и здесь просто не заполняется).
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
            // Старые dockerd без `online_cpus`: длина `percpu_usage` (так велит API).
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
  /** Клиент на сокете `DOCKER_SOCKET` из конфига. */
  static readonly layer: Layer.Layer<DockerClient, never, AgentConfig> =
    Layer.effect(
      DockerClient,
      AgentConfig.useSync((config) => make(config.dockerSocket)),
    );
}
