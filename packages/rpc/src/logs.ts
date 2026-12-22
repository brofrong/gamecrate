// Общий модуль для агента и оркестратора, чтобы маскирование и формат строк лога
// совпадали на обеих сторонах `agent.logs`.
import { Cause, Redacted, Schema } from "effect";
import { logLevels, logSources } from "./literals";

/**
 * `agent` — `Effect.log*` агента; `steam` — файлы Steam (`content_log`, `connection_log`…);
 * `container` — stdout/stderr контейнера; `boot` — консоль загрузки облачного сервера;
 * `orchestrator` — `Effect.log*` оркестратора.
 */
export const LogSource = Schema.Literals(logSources);
export type LogSource = typeof LogSource.Type;

/** Собираем от Info: Debug/Trace — нет. */
export const LogLevelName = Schema.Literals(logLevels);
export type LogLevelName = typeof LogLevelName.Type;

/**
 * `at` — время на источнике (ISO 8601); `stream` — файл/поток у `steam`/`container`.
 * `sessionId`/`installJobId` — только если привязка известна там, где строка родилась.
 * `workerId` нет намеренно: оркестратор берёт его из авторизации соединения, а не из данных.
 */
export const LogLine = Schema.Struct({
  at: Schema.String,
  source: LogSource,
  stream: Schema.optional(Schema.String),
  level: LogLevelName,
  message: Schema.String,
  fields: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  sessionId: Schema.optional(Schema.String),
  installJobId: Schema.optional(Schema.String),
});
export type LogLine = typeof LogLine.Type;

/**
 * `flushed` — `flushId` из `FlushLogs`: последняя пачка, её ждёт скейлер перед удалением сервера.
 */
export const AgentLogBatch = Schema.Struct({
  lines: Schema.Array(LogLine),
  flushed: Schema.optional(Schema.String),
});
export type AgentLogBatch = typeof AgentLogBatch.Type;

/** Строка длиннее обрезается (`truncateLine`). */
export const LOG_LINE_MAX_BYTES = 8192;
/** `fields` длиннее в JSON заменяются на `{ truncated }` (`safeFields`). */
export const LOG_FIELDS_MAX_BYTES = 4096;
export const LOG_BATCH_MAX_LINES = 500;
/** Имя способности в `AgentConnect.capabilities`: агент умеет слать `agent.logs`. */
export const LOGS_CAPABILITY = "logs";
export const LOG_TRUNCATED_MARK = " …[обрезано]";

/** Строка-маркер вместо строк, выброшенных при переполнении буфера. */
export const droppedMessage = (n: number): string => `пропущено ${n} строк`;

const utf8Encoder = new TextEncoder();

/** Обрезка по байтам UTF-8 без разрыва символа; метка в `maxBytes` не входит. */
export const truncateLine = (
  text: string,
  maxBytes: number = LOG_LINE_MAX_BYTES,
): string => {
  if (utf8Encoder.encode(text).length <= maxBytes) return text;
  let result = "";
  let bytes = 0;
  for (const ch of text) {
    const chBytes = utf8Encoder.encode(ch).length;
    if (bytes + chBytes > maxBytes) break;
    result += ch;
    bytes += chBytes;
  }
  return result + LOG_TRUNCATED_MARK;
};

/**
 * `exchange_?code`/`device_?code` — одноразовые коды Epic; они везде `Redacted`, это
 * страховка на случай поля или пары `EXCHANGE_CODE=…` в тексте.
 */
const SECRET_KEYS =
  "password|passwd|token|secret|refresh_token|access_token|api_key|exchange_?code|device_?code";

/**
 * Проверка имени ключа объекта. Только в конце имени: ловит `apiToken` и
 * `SELECTEL_PASSWORD`, но не `tokenWorkerId`, где значение не секрет.
 */
const secretKeyRe = new RegExp(`(?:${SECRET_KEYS})$`, "i");

/** JWT (`eyJ…`) и refresh-токен Steam (`eyAid…`) — три точкой разделённые части. */
const jwtOrSteamRefreshRe =
  /\bey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const bearerRe = /(\bBearer\s+)\S+/gi;
/** Подпись и ключ в presigned-ссылке S3: по ним объект скачивает кто угодно, пока ссылка жива. */
const presignedQueryRe =
  /(\bX-Amz-(?:Signature|Credential|Security-Token)=)[^&\s"]+/gi;
const workerTokenRe = /\bcgw_[A-Za-z0-9_-]{20,}/g;
const jsonKeyValueRe = new RegExp(
  `("(?:${SECRET_KEYS})"\\s*:\\s*)"[^"]*"`,
  "gi",
);
/**
 * Слева lookbehind, а не `\b`: `\b` не видит границу между `_` и буквой и пропустил бы
 * `SELECTEL_PASSWORD=…`.
 */
const plainKeyValueRe = new RegExp(
  `((?<![A-Za-z0-9])(?:${SECRET_KEYS})\\s*[:=]\\s*)[^,;&"\\s]+`,
  "gi",
);

/**
 * `extra` короче 6 символов пропускается — иначе маскировка сама становится шумом.
 * Вызывается и на агенте, и в оркестраторе: старый или чужой агент мог не маскировать.
 */
export const maskSecrets = (
  text: string,
  extra: ReadonlyArray<string> = [],
): string => {
  let result = text
    .replace(jwtOrSteamRefreshRe, "***")
    .replace(bearerRe, "$1***")
    .replace(presignedQueryRe, "$1***")
    .replace(workerTokenRe, "***")
    .replace(jsonKeyValueRe, '$1"***"')
    .replace(plainKeyValueRe, "$1***");
  for (const value of extra) {
    if (value.length < 6) continue;
    result = result.split(value).join("***");
  }
  return result;
};

const safeJsonStringify = (value: unknown): string => {
  try {
    const json = JSON.stringify(value);
    return json ?? String(value);
  } catch {
    return String(value);
  }
};

const MAX_FIELDS_DEPTH = 4;

const toSafeValue = (
  value: unknown,
  extra: ReadonlyArray<string> | undefined,
  depth: number,
): unknown => {
  if (value === null || value === undefined) return value;
  if (Redacted.isRedacted(value)) return "<redacted>";
  if (value instanceof Error) return value.message;
  if (Cause.isCause(value)) return Cause.pretty(value);
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return maskSecrets(value, extra);
  if (
    (typeof value === "number" && !Number.isFinite(value)) ||
    typeof value === "symbol" ||
    typeof value === "function"
  )
    return String(value);
  if (depth >= MAX_FIELDS_DEPTH) {
    // Глубже по ключам не разбираем, но секреты могли быть — маскируем JSON целиком.
    return typeof value === "object"
      ? maskSecrets(safeJsonStringify(value), extra)
      : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toSafeValue(item ?? null, extra, depth + 1));
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (item === undefined) continue;
      // По имени ключа: значение может не подходить ни под одну маску по форме.
      result[key] =
        typeof item === "string" && secretKeyRe.test(key)
          ? "***"
          : toSafeValue(item, extra, depth + 1);
    }
    return result;
  }
  return value;
};

/**
 * JSON-безопасная замаскированная копия полей; слишком длинная — `{ truncated }`. Кодек RPC, в
 * отличие от `JSON.stringify`, на `undefined` и `NaN` отказывает всей пачке, поэтому их тут нет.
 */
export const safeFields = (
  value: unknown,
  extra?: ReadonlyArray<string>,
): Record<string, unknown> | undefined => {
  if (value === null || value === undefined || typeof value !== "object") {
    return undefined;
  }
  const safe = toSafeValue(value, extra, 0) as Record<string, unknown>;
  const json = safeJsonStringify(safe);
  const jsonBytes = utf8Encoder.encode(json);
  if (jsonBytes.length <= LOG_FIELDS_MAX_BYTES) return safe;
  const truncatedBytes = jsonBytes.slice(0, LOG_FIELDS_MAX_BYTES);
  return { truncated: new TextDecoder().decode(truncatedBytes) };
};

/**
 * Разбор `options.message` Effect Logger: одинарный вызов может дать не-массив.
 * Первый объект среди остальных частей становится `fields`. `cause` маскируется: в текст
 * ошибки Steam легко попадает refresh-токен.
 */
export const logMessageParts = (
  message: unknown,
  cause?: Cause.Cause<unknown>,
  extra?: ReadonlyArray<string>,
): { message: string; fields?: Record<string, unknown> } => {
  const parts: ReadonlyArray<unknown> = Array.isArray(message)
    ? message
    : [message];
  const [first, ...rest] = parts;
  const textParts: Array<string> = [
    typeof first === "string" ? first : safeJsonStringify(first),
  ];
  let fields: Record<string, unknown> | undefined;
  for (const part of rest) {
    if (
      fields === undefined &&
      typeof part === "object" &&
      part !== null &&
      !Array.isArray(part) &&
      !Redacted.isRedacted(part) &&
      !(part instanceof Error) &&
      !Cause.isCause(part) &&
      !(part instanceof Date)
    ) {
      fields = safeFields(part, extra);
    } else {
      textParts.push(typeof part === "string" ? part : safeJsonStringify(part));
    }
  }
  if (cause !== undefined && cause.reasons.length > 0) {
    fields = {
      ...fields,
      cause: truncateLine(
        maskSecrets(Cause.pretty(cause), extra),
        LOG_FIELDS_MAX_BYTES,
      ),
    };
  }
  const text = textParts.join(" ");
  return fields === undefined ? { message: text } : { message: text, fields };
};
