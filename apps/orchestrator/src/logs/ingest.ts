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
 * `boot`/`orchestrator` не агентские (консоль загрузки читает оркестратор сам, свои строки
 * пишет напрямую): строка с таким `source` от агента выбрасывается.
 */
const ALLOWED_SOURCES: ReadonlySet<string> = new Set([
  "agent",
  "steam",
  "container",
]);

/** Имя облачного сервера по шаблону скейлера (`sel-<6 hex>`). */
const CLOUD_SERVER_NAME_RE = /^sel-[0-9a-f]{6}$/;

/**
 * `name` → `cloudServer` только по форме имени сервера скейлера (иначе это, например, название
 * игры). `workerId` отсюда `ingestAgentLogs` не берёт: колонка — всегда воркер соединения.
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
 * Оркестратор не доверяет присланному: обрезает пачку до `LOG_BATCH_MAX_LINES` и маскирует
 * `message` сам — старый или чужой агент мог не маскировать секреты. `workerId` — всегда
 * воркер соединения, `fields.workerId` не доверяется. Нечитаемое `at` → `receivedAt`.
 *
 * Ошибка вставки — дефект: агент не получит подтверждения и повторит пачку. Сама пачка не
 * логируется — иначе строки лога порождали бы новые строки лога.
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
