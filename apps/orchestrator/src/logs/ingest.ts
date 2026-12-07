// Приём пачки логов агента (`agent.logs`): отбор источников, маскирование и
// обрезка строк, сопоставление полей колонкам, запись в общую таблицу логов
// (спека 2026-12-07 «Логи в админке», задача 3).
import { insertLogs, type Db, type NewLogRow } from "@cg/db";
import {
  type AgentLogBatch,
  LOG_BATCH_MAX_LINES,
  maskSecrets,
  safeFields,
  truncateLine,
} from "@cg/rpc";
import { Effect } from "effect";

/**
 * Источники, которые принимает `agent.logs`: `boot`/`orchestrator` — не
 * агентские (консоль загрузки читает оркестратор сам, свои строки пишет
 * напрямую, задача 4) — строка с таким `source` от агента выбрасывается.
 */
const ALLOWED_SOURCES: ReadonlySet<string> = new Set([
  "agent",
  "steam",
  "container",
]);

/** Имя облачного сервера по шаблону скейлера (`sel-<6 hex>`, `cloud/*`). */
const CLOUD_SERVER_NAME_RE = /^sel-[0-9a-f]{6}$/;

/**
 * Сопоставляет поля строки лога колонкам таблицы `logs` — `jobId` → `installJobId`,
 * `name` → `cloudServer`, но только когда оно похоже на имя облачного сервера
 * скейлера (иначе это что-то другое, например название игры): `workerId` сюда
 * тоже попадает (поле лога), но `ingestAgentLogs` его не использует — колонка
 * `workerId` строки всегда берётся из соединения, а не из присланных данных.
 */
export const fieldsToColumns = (
  fields: Record<string, unknown> | undefined,
): {
  workerId?: string;
  sessionId?: string;
  installJobId?: string;
  cloudServer?: string;
} => {
  if (fields === undefined) return {};
  const result: {
    workerId?: string;
    sessionId?: string;
    installJobId?: string;
    cloudServer?: string;
  } = {};
  if (typeof fields.workerId === "string") result.workerId = fields.workerId;
  if (typeof fields.sessionId === "string") {
    result.sessionId = fields.sessionId;
  }
  if (typeof fields.jobId === "string") result.installJobId = fields.jobId;
  if (
    typeof fields.name === "string" &&
    CLOUD_SERVER_NAME_RE.test(fields.name)
  ) {
    result.cloudServer = fields.name;
  }
  return result;
};

/**
 * Пишет пачку `agent.logs` в таблицу `logs`: берёт первые `LOG_BATCH_MAX_LINES`
 * строк (агент и сам не должен прислать больше, но оркестратор не доверяет
 * чужим данным), отбрасывает строки не из `agent`/`steam`/`container`,
 * маскирует и обрезает `message` (`maskSecrets` + `truncateLine` — секрет не
 * должен попасть в базу, даже если его прислал старый/чужой агент без
 * собственного маскирования), приводит `fields` через `safeFields`.
 * Нечитаемое `at` заменяется на `receivedAt` (момент приёма пачки, его
 * передаёт вызывающий код — `agent.logs` хендлер). `workerId` строки — всегда
 * воркер соединения: поле `fields.workerId`, если оно есть в строке, не
 * доверяется. `sessionId`/`installJobId` берутся из самой строки, если они
 * там есть, иначе — из `fieldsToColumns(line.fields)`.
 *
 * Ошибка вставки (`insertLogs`) — дефект: `agent.logs` упадёт, агент не
 * получит подтверждения и повторит пачку (задача 5, «доставка как получится»).
 * Сама пачка не логируется — иначе строки лога порождали бы новые строки лога.
 */
export const ingestAgentLogs = (
  workerId: string,
  batch: AgentLogBatch,
  receivedAt: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const rows: Array<NewLogRow> = [];
    for (const line of batch.lines.slice(0, LOG_BATCH_MAX_LINES)) {
      if (!ALLOWED_SOURCES.has(line.source)) continue;
      const at = new Date(line.at);
      const columns = fieldsToColumns(line.fields);
      rows.push({
        at: Number.isNaN(at.getTime()) ? receivedAt : at,
        receivedAt,
        source: line.source,
        stream: line.stream,
        level: line.level,
        message: truncateLine(maskSecrets(line.message)),
        fields: safeFields(line.fields),
        workerId,
        sessionId: line.sessionId ?? columns.sessionId,
        installJobId: line.installJobId ?? columns.installJobId,
        cloudServer: columns.cloudServer,
      });
    }
    yield* insertLogs(rows);
  });
