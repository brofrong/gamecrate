// Приём пачки логов агента (`agent.logs`): маскирование, обрезка, отбор
// источников и сопоставление полей колонкам (спека 2026-12-07 «Логи в
// админке», задача 3).
import { describe, expect, it } from "bun:test";
import { Db, logs } from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type AgentLogBatch,
  LOG_BATCH_MAX_LINES,
  LOG_LINE_MAX_BYTES,
  LOG_TRUNCATED_MARK,
} from "@cg/rpc";
import { Effect } from "effect";
import { fieldsToColumns, ingestAgentLogs } from "../../src/logs/ingest";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

describe("ingestAgentLogs", () => {
  it("stores lines under the connection worker, not the line's own workerId", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const batch: AgentLogBatch = {
          lines: [
            {
              at: "2026-12-07T10:00:00.000Z",
              source: "agent",
              level: "Info",
              message: "hello from agent",
              fields: { workerId: "other" },
            },
          ],
        };
        yield* ingestAgentLogs(
          "w-1",
          batch,
          new Date("2026-12-07T10:00:01.000Z"),
        );
        const rows = yield* db.select().from(logs);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.workerId).toBe("w-1");
      }),
    ));

  it("masks a steam refresh token sent unmasked", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const token =
          "eyAidGVzdCI6InJlZnJlc2gifQ.fakepayloadpart.fakesignaturepart";
        const batch: AgentLogBatch = {
          lines: [
            {
              at: "2026-12-07T10:00:00.000Z",
              source: "steam",
              stream: "connection_log",
              level: "Warn",
              message: `logged in with refresh token ${token}`,
            },
          ],
        };
        yield* ingestAgentLogs("w-1", batch, new Date());
        const [row] = yield* db.select().from(logs);
        expect(row?.message).not.toContain("eyAid");
        expect(row?.message).not.toContain(token);
      }),
    ));

  it("truncates long lines and caps the batch at 500", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const lines: AgentLogBatch["lines"] = Array.from(
          { length: 600 },
          () => ({
            at: "2026-12-07T10:00:00.000Z",
            source: "container" as const,
            level: "Info" as const,
            message: "x".repeat(10 * 1024),
          }),
        );
        yield* ingestAgentLogs("w-1", { lines }, new Date());
        const rows = yield* db.select().from(logs);
        expect(rows).toHaveLength(LOG_BATCH_MAX_LINES);
        const markBytes = utf8Bytes(LOG_TRUNCATED_MARK);
        for (const row of rows) {
          expect(utf8Bytes(row.message)).toBeLessThanOrEqual(
            LOG_LINE_MAX_BYTES + markBytes,
          );
          expect(row.message.endsWith(LOG_TRUNCATED_MARK)).toBe(true);
        }
      }),
    ));

  it("drops boot/orchestrator lines from an agent and uses receivedAt for a bad at", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const receivedAt = new Date("2026-12-07T12:00:00.000Z");
        const batch: AgentLogBatch = {
          lines: [
            {
              at: "not-a-date",
              source: "agent",
              level: "Info",
              message: "bad at",
            },
            {
              at: "2026-12-07T10:00:00.000Z",
              source: "boot",
              level: "Info",
              message: "boot line",
            },
            {
              at: "2026-12-07T10:00:00.000Z",
              source: "orchestrator",
              level: "Info",
              message: "orchestrator line",
            },
          ],
        };
        yield* ingestAgentLogs("w-1", batch, receivedAt);
        const rows = yield* db.select().from(logs);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.message).toBe("bad at");
        expect(rows[0]?.at.toISOString()).toBe(receivedAt.toISOString());
      }),
    ));
});

describe("fieldsToColumns", () => {
  it("maps jobId and only sel- names", () => {
    expect(fieldsToColumns({ jobId: "j", name: "Green Hell" })).toEqual({
      installJobId: "j",
    });
    expect(fieldsToColumns({ name: "sel-593e48" })).toEqual({
      cloudServer: "sel-593e48",
    });
  });
});
