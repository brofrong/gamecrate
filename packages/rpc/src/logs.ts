// Общая схема строк лога, маскирование секретов и пачка логов агента (спека
// 2026-12-07 «Логи в админке»). Используется агентом (Task 5) и оркестратором
// (Task 4) — оба логгера и приём `agent.logs` строят строки через этот модуль,
// чтобы маскирование и формат совпадали на обеих сторонах канала.
import { Cause, Redacted, Schema } from "effect";

/**
 * Откуда строка лога: сам агент (`Effect.log*`), файл/поток Steam
 * (`content_log`, `connection_log`...), вывод контейнера (stdout/stderr),
 * консоль загрузки облачного сервера, оркестратор.
 */
export const LogSource = Schema.Literals([
  "agent",
  "steam",
  "container",
  "boot",
  "orchestrator",
]);
export type LogSource = typeof LogSource.Type;

/** Имена уровней Effect Logger, которые собираем (спека §1: от Info, Debug/Trace — нет). */
export const LogLevelName = Schema.Literals(["Info", "Warn", "Error", "Fatal"]);
export type LogLevelName = typeof LogLevelName.Type;

/**
 * Строка лога — общий формат пачки агента (`AgentLogBatch`) и хранения в
 * Postgres (Task 2). `at` — время события на источнике (ISO 8601); `stream` —
 * имя файла/потока у `source: "steam" | "container"` (`content_log`, `stdout`…).
 * `sessionId`/`installJobId` — привязка, если она известна там, где строка
 * возникла; `workerId` в строку не входит — оркестратор берёт его из
 * авторизации соединения агента, а не из присланных данных.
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
 * Пачка строк лога агента (`agent.logs`). `flushed` — `flushId` из команды
 * `FlushLogs`: если указан, это последняя пачка досылки буфера перед
 * удалением облачного сервера (скейлер ждёт её, спека §«Загрузка облачного
 * сервера»).
 */
export const AgentLogBatch = Schema.Struct({
  lines: Schema.Array(LogLine),
  flushed: Schema.optional(Schema.String),
});
export type AgentLogBatch = typeof AgentLogBatch.Type;

/** Строка длиннее — обрезается (`truncateLine`), спека §«Доставка с агента». */
export const LOG_LINE_MAX_BYTES = 8192;
/** `fields` длиннее в JSON — заменяются на `{ truncated }` (`safeFields`). */
export const LOG_FIELDS_MAX_BYTES = 4096;
/** Пачка агента — не больше стольки строк за раз. */
export const LOG_BATCH_MAX_LINES = 500;
/** Имя способности в `AgentConnect.capabilities`: агент умеет слать `agent.logs`. */
export const LOGS_CAPABILITY = "logs";
/** Метка в конце обрезанной строки. */
export const LOG_TRUNCATED_MARK = " …[обрезано]";

/** Строка-маркер вместо выброшенных по переполнению буфера строк. */
export const droppedMessage = (n: number): string => `пропущено ${n} строк`;

const utf8Encoder = new TextEncoder();

/**
 * Обрезка строки по байтам UTF-8 без разрыва символа — отдаёт как можно
 * больше текста в пределах `maxBytes`, затем дописывает `LOG_TRUNCATED_MARK`
 * (сама метка в лимит байт не входит). Короткая строка возвращается как есть.
 */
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
 * Ключи, после которых прячем значение (регистр не важен, ключ остаётся).
 * `exchange_?code`/`device_?code` — одноразовые коды Epic Games (код обмена для
 * запуска/установки EGS-игры и код устройства входа, план «Epic Games Store»):
 * в логи они не попадают (везде `Redacted`), это страховка на случай поля
 * `exchangeCode`/`deviceCode` или пары `EXCHANGE_CODE=…` в тексте.
 */
const SECRET_KEYS =
  "password|passwd|token|secret|refresh_token|access_token|api_key|exchange_?code|device_?code";

/**
 * То же `SECRET_KEYS`, но как проверка имени ключа объекта (`toSafeValue`,
 * review M2) — а не формы `ключ=значение`/`"ключ":"значение"` в тексте.
 * Без учёта регистра и только в конце имени: ловит camelCase (`apiToken`) и
 * префиксы с `_` (`SELECTEL_PASSWORD`), но не поля вроде `tokenWorkerId`,
 * где слово стоит в начале и значение не секрет.
 */
const secretKeyRe = new RegExp(`(?:${SECRET_KEYS})$`, "i");

/** JWT (`eyJ…`) и refresh-токен Steam (`eyAid…`) — три точкой разделённые части. */
const jwtOrSteamRefreshRe =
  /\bey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
/** `Authorization: Bearer <значение>` — прячем только значение. */
const bearerRe = /(\bBearer\s+)\S+/gi;
/** Постоянный токен воркера (`cgw_…`, см. `AgentConnect.token`). */
const workerTokenRe = /\bcgw_[A-Za-z0-9_-]{20,}/g;
/** `"password":"значение"` — JSON-ключ, прячем только значение, кавычки остаются. */
const jsonKeyValueRe = new RegExp(
  `("(?:${SECRET_KEYS})"\\s*:\\s*)"[^"]*"`,
  "gi",
);
/**
 * `password=значение` / `passwd: значение` — значение до `,`/`;`/`&`/`"`/пробела/конца строки.
 * Слева — не `\b` (он не видит границу между `_` и буквой), а негативный
 * lookbehind на букву/цифру: ловит ключ и с префиксом переменной окружения
 * (`SELECTEL_PASSWORD=…`, `CG_REGISTRY_PASSWORD=…`, `WORKER_TOKEN=…`,
 * review M1), и голый (`password=…`).
 */
const plainKeyValueRe = new RegExp(
  `((?<![A-Za-z0-9])(?:${SECRET_KEYS})\\s*[:=]\\s*)[^,;&"\\s]+`,
  "gi",
);

/**
 * Прячет известные формы секретов (JWT/refresh-токен Steam, `Bearer …`,
 * токен воркера `cgw_…`, значения ключей `password`/`token`/… в формах
 * `k=v`/`k: v`/`"k":"v"`) и точные значения из `extra` (игнорируя короче 6
 * символов — иначе маскировка сама становится шумом). Вызывается на агенте
 * перед отправкой и в оркестраторе при приёме (спека: секреты не логировать
 * и не хранить, даже если прислал старый/чужой агент без маскирования).
 */
export const maskSecrets = (
  text: string,
  extra: ReadonlyArray<string> = [],
): string => {
  let result = text
    .replace(jwtOrSteamRefreshRe, "***")
    .replace(bearerRe, "$1***")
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
  if (depth >= MAX_FIELDS_DEPTH) {
    // Глубже не разбираем по ключам, но секреты внутри всё равно могли быть —
    // маскируем сериализованный JSON целиком, тем же `extra`.
    return typeof value === "object"
      ? maskSecrets(safeJsonStringify(value), extra)
      : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toSafeValue(item, extra, depth + 1));
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>,
    )) {
      // M2: по имени ключа, а не только по форме значения — ключ вроде
      // `password`/`apiToken` прячет строковое значение целиком, даже если
      // оно не похоже по форме ни на одно из известных масок.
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
 * JSON-безопасная копия полей лога для `LogLine.fields`: `Redacted` →
 * `"<redacted>"`, `Error` → `message`, `Cause` → `Cause.pretty`, `bigint` →
 * строка, `Date` → ISO, глубина ≤ 4; строковые листья — через `maskSecrets`.
 * Если итоговый JSON длиннее `LOG_FIELDS_MAX_BYTES` — результат заменяется на
 * `{ truncated: <первые LOG_FIELDS_MAX_BYTES байт JSON> }`, чтобы одно большое
 * поле не раздуло строку лога. Не объект/массив (и `null`/`undefined`) — поля нет.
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
 * Разбор `options.message` Effect Logger: `Effect.logInfo("msg", {a:1})` даёт
 * `["msg", {a:1}]`, одинарный вызов может дать не-массив или массив из одного
 * элемента — обе формы приводятся к массиву. Первый элемент — текст строки
 * (не строка → JSON); один объект среди остальных элементов становится
 * `fields` (через `safeFields`), остальные элементы дописываются к тексту
 * через пробел. Непустой `cause` добавляет `fields.cause = Cause.pretty(cause)`
 * (замаскировано `maskSecrets` и обрезано до `LOG_FIELDS_MAX_BYTES` — в
 * причину падения легко попадает секрет, например текст ошибки Steam с
 * refresh-токеном). `extra` — те же точные значения секретов, что и у
 * `maskSecrets`/`safeFields` (переменные окружения агента и т. п.); необязателен.
 * Общий для логгеров агента (Task 5) и оркестратора (Task 4), чтобы строка в
 * БД выглядела одинаково для обоих.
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
