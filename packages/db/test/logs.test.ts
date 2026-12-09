import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import {
  Db,
  deleteInBatches,
  insertBootLines,
  insertLogs,
  LOG_ROW_OVERHEAD_BYTES,
  type LogRow,
  logs,
  pruneLogs,
  pruneLogsBySize,
  queryLogs,
} from "../src/index";
import { DbTest } from "./testDb";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const minutes = (n: number) => n * 60_000;
const days = (n: number) => n * 24 * 60 * 60_000;
const hours = (n: number) => n * 60 * 60_000;

const BASE = new Date("2026-12-01T00:00:00Z");
const RANGE = {
  from: new Date("2026-01-01T00:00:00Z"),
  to: new Date("2027-01-01T00:00:00Z"),
};

describe("logs", () => {
  it("insertLogs then queryLogs filters by session, source, level and text", () =>
    run(
      Effect.gen(function* () {
        yield* insertLogs([
          {
            at: new Date(BASE.getTime()),
            source: "agent",
            level: "Info",
            message: "normal start",
            sessionId: "s1",
          },
          {
            at: new Date(BASE.getTime() + minutes(1)),
            source: "steam",
            level: "Warn",
            message: "steam retry",
            sessionId: "s1",
          },
          {
            at: new Date(BASE.getTime() + minutes(2)),
            source: "agent",
            level: "Error",
            message: "boom 100% cpu",
            sessionId: "s2",
          },
          {
            at: new Date(BASE.getTime() + minutes(3)),
            source: "container",
            level: "Info",
            message: "cpu at 100A done",
            sessionId: "s2",
          },
          {
            at: new Date(BASE.getTime() + minutes(4)),
            source: "orchestrator",
            level: "Fatal",
            message: "install crashed",
            installJobId: "j1",
          },
          {
            at: new Date(BASE.getTime() + minutes(5)),
            source: "agent",
            level: "Info",
            message: "another agent line",
            sessionId: "s1",
          },
        ]);

        const bySession = yield* queryLogs({
          sessionId: "s1",
          ...RANGE,
          limit: 10,
        });
        expect(bySession.rows.map((r) => r.message)).toEqual([
          "normal start",
          "steam retry",
          "another agent line",
        ]);

        const bySource = yield* queryLogs({
          sources: ["container"],
          ...RANGE,
          limit: 10,
        });
        expect(bySource.rows.map((r) => r.message)).toEqual([
          "cpu at 100A done",
        ]);

        const byLevel = yield* queryLogs({
          levels: ["Error", "Fatal"],
          ...RANGE,
          limit: 10,
        });
        expect(byLevel.rows.map((r) => r.message)).toEqual([
          "boom 100% cpu",
          "install crashed",
        ]);

        // Экранирование `%` — литеральный поиск, не маска LIKE: не находит
        // "100A done" (где % сработал бы как wildcard, если бы не экранировался).
        const byText = yield* queryLogs({
          text: "100%",
          ...RANGE,
          limit: 10,
        });
        expect(byText.rows.map((r) => r.message)).toEqual(["boom 100% cpu"]);

        const combined = yield* queryLogs({
          sessionId: "s2",
          sources: ["agent"],
          ...RANGE,
          limit: 10,
        });
        expect(combined.rows.map((r) => r.message)).toEqual(["boom 100% cpu"]);
      }),
    ));

  it("queryLogs by cloudServer matches boot rows and agent rows of that worker", () =>
    run(
      Effect.gen(function* () {
        yield* insertLogs([
          {
            at: new Date(BASE.getTime()),
            source: "boot",
            level: "Info",
            message: "boot output",
            cloudServer: "sel-abc",
          },
          {
            at: new Date(BASE.getTime() + minutes(1)),
            source: "agent",
            level: "Info",
            message: "agent log on cloud worker",
            workerId: "sel-abc",
          },
          {
            at: new Date(BASE.getTime() + minutes(2)),
            source: "agent",
            level: "Info",
            message: "unrelated worker log",
            workerId: "other-worker",
          },
          {
            at: new Date(BASE.getTime() + minutes(3)),
            source: "boot",
            level: "Info",
            message: "other boot",
            cloudServer: "other-server",
          },
        ]);

        const result = yield* queryLogs({
          cloudServer: "sel-abc",
          ...RANGE,
          limit: 10,
        });
        expect(result.rows.map((r) => r.message)).toEqual([
          "boot output",
          "agent log on cloud worker",
        ]);
      }),
    ));

  it("queryLogs returns the newest page ascending and pages older by cursor", () =>
    run(
      Effect.gen(function* () {
        yield* insertLogs(
          Array.from({ length: 7 }, (_, i) => ({
            at: new Date(BASE.getTime() + minutes(i + 1)),
            source: "agent" as const,
            level: "Info" as const,
            message: `line ${i + 1}`,
          })),
        );
        const db = yield* Db;
        const all = yield* db.select().from(logs).orderBy(logs.at);
        expect(all).toHaveLength(7);
        const cursorOf = (row: LogRow) => ({ at: row.at, id: row.id });

        const page1 = yield* queryLogs({ ...RANGE, limit: 3 });
        expect(page1.rows.map((r) => r.message)).toEqual([
          "line 5",
          "line 6",
          "line 7",
        ]);
        expect(page1.hasOlder).toBe(true);

        const page2 = yield* queryLogs({
          ...RANGE,
          limit: 3,
          before: cursorOf(page1.rows[0]!),
        });
        expect(page2.rows.map((r) => r.message)).toEqual([
          "line 2",
          "line 3",
          "line 4",
        ]);

        const page3 = yield* queryLogs({
          ...RANGE,
          limit: 3,
          before: cursorOf(page2.rows[0]!),
        });
        expect(page3.rows.map((r) => r.message)).toEqual(["line 1"]);
        expect(page3.hasOlder).toBe(false);
      }),
    ));

  it("queryLogs afterId returns rows inserted later even with older at", () =>
    run(
      Effect.gen(function* () {
        yield* insertLogs(
          Array.from({ length: 5 }, (_, i) => ({
            at: new Date(BASE.getTime() + minutes(i + 1)),
            source: "agent" as const,
            level: "Info" as const,
            message: `line ${i + 1}`,
          })),
        );
        const db = yield* Db;
        const before = yield* db.select().from(logs).orderBy(logs.at);
        const lastId = before[before.length - 1]!.id;

        // Строка с более ранним `at`, но вставленная позже (поздно пришедшая
        // с агента) — должна получить больший `id`.
        yield* insertLogs([
          {
            at: new Date(BASE.getTime() + minutes(1)),
            source: "agent",
            level: "Info",
            message: "late arrival",
          },
        ]);

        const result = yield* queryLogs({
          ...RANGE,
          limit: 10,
          afterId: lastId,
        });
        expect(result.rows.map((r) => r.message)).toEqual(["late arrival"]);
        expect(result.hasOlder).toBe(false);
      }),
    ));

  // Итоговое ревью, Important M7: сортировка afterId-страницы по `(at, id)`
  // могла пропускать строки. Клиент (web `LogsTab`) запоминает
  // `afterId = max(id)` среди уже полученных строк и опрашивает дальше —
  // если на первой странице из-за `limit` в неё попадает строка с большим
  // `id`, но более ранним `at` (опоздавшая), а строка с id между ними
  // отсортирована позже по `at` и не попадает в страницу, следующий опрос
  // с `afterId = max(id)` страницы её уже не увидит (`id > afterId`
  // исключает и её). Сортировка по одному `id` гарантирует: вторая страница
  // всегда начинается сразу после последней строки первой, без пробелов.
  it("queryLogs afterId pages by id without gaps when at is out of id order", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const before = yield* db.select().from(logs).orderBy(logs.at);
        const baseline = before[before.length - 1]?.id ?? 0;

        // Вставляются по одной — это фиксирует порядок `id` независимо от
        // `at`: id растёт в порядке вставки 1→2→3, а `at` — не монотонно
        // (вторая строка "раньше" первой).
        yield* insertLogs([
          {
            at: new Date(BASE.getTime() + minutes(5)),
            source: "agent",
            level: "Info",
            message: "id+1 late at",
          },
        ]);
        yield* insertLogs([
          {
            at: new Date(BASE.getTime() + minutes(1)),
            source: "agent",
            level: "Info",
            message: "id+2 early at",
          },
        ]);
        yield* insertLogs([
          {
            at: new Date(BASE.getTime() + minutes(3)),
            source: "agent",
            level: "Info",
            message: "id+3 mid at",
          },
        ]);

        const page1 = yield* queryLogs({
          ...RANGE,
          limit: 2,
          afterId: baseline,
        });
        expect(page1.rows.map((r) => r.message)).toEqual([
          "id+1 late at",
          "id+2 early at",
        ]);
        expect(page1.hasOlder).toBe(false);

        const cursor = page1.rows[page1.rows.length - 1]!.id;
        const page2 = yield* queryLogs({
          ...RANGE,
          limit: 10,
          afterId: cursor,
        });
        expect(page2.rows.map((r) => r.message)).toEqual(["id+3 mid at"]);
      }),
    ));

  it("pruneLogs keeps container 7 days and others 30 days", () =>
    run(
      Effect.gen(function* () {
        const now = BASE;
        yield* insertLogs([
          {
            at: new Date(now.getTime() - days(8)),
            source: "container",
            level: "Info",
            message: "old container",
          },
          {
            at: new Date(now.getTime() - days(6)),
            source: "container",
            level: "Info",
            message: "recent container",
          },
          {
            at: new Date(now.getTime() - days(29)),
            source: "agent",
            level: "Info",
            message: "recent agent",
          },
          {
            at: new Date(now.getTime() - days(31)),
            source: "agent",
            level: "Info",
            message: "old agent",
          },
        ]);

        const deleted = yield* pruneLogs(now);
        expect(deleted).toBe(2);

        const db = yield* Db;
        const remaining = (yield* db.select().from(logs)).map((r) => r.message);
        expect(remaining.sort()).toEqual(
          ["recent container", "recent agent"].sort(),
        );
      }),
    ));

  // Итоговое ревью, Important I2: `pruneLogs`/`pruneLogsBySize` не должны
  // собирать удалённые id в JS-массив (риск OOM на оркестраторе с 256 МБ) —
  // удаление идёт пачками, и количество считает сама БД. Маленький
  // `batchSize` здесь прогоняет цикл через несколько итераций без вставки
  // десятков тысяч строк.
  it("deleteInBatches deletes more rows than one batch and returns the exact count", () =>
    run(
      Effect.gen(function* () {
        const agentRows = Array.from({ length: 7 }, (_, i) => ({
          at: new Date(BASE.getTime() + i * 1000),
          source: "agent" as const,
          level: "Info" as const,
          message: `agent ${i}`,
        }));
        const containerRows = Array.from({ length: 2 }, (_, i) => ({
          at: new Date(BASE.getTime() + i * 1000),
          source: "container" as const,
          level: "Info" as const,
          message: `container ${i}`,
        }));
        yield* insertLogs([...agentRows, ...containerRows]);

        const deleted = yield* deleteInBatches(eq(logs.source, "agent"), 3);
        expect(deleted).toBe(7);

        const db = yield* Db;
        const remaining = yield* db.select().from(logs);
        expect(remaining).toHaveLength(2);
        expect(remaining.every((r) => r.source === "container")).toBe(true);
      }),
    ));

  it("LOG_ROW_OVERHEAD_BYTES — измеренный оверхед строки, а не старая оценка в 150 байт", () => {
    // Прод-замер 2026-12-09: 5 742 592 Б на 16 815 строк ≈ 341 Б/строку
    // целиком (с индексами), из них текст сообщения и `fields` — в среднем
    // 86 Б, то есть оверхед ≈ 255 Б. Старая константа 150 занижала его
    // почти вдвое, слишком большая — чистила бы таблицу задолго до лимита.
    expect(LOG_ROW_OVERHEAD_BYTES).toBeGreaterThanOrEqual(240);
    expect(LOG_ROW_OVERHEAD_BYTES).toBeLessThanOrEqual(280);
  });

  it("pruneLogsBySize deletes oldest container rows first", () =>
    run(
      Effect.gen(function* () {
        // Сообщение 850 байт плюс оверхед `LOG_ROW_OVERHEAD_BYTES` — формула
        // `pruneLogsBySize`, без `fields`.
        const msg = "x".repeat(850);
        const containerRows = Array.from({ length: 10 }, (_, i) => ({
          at: new Date(BASE.getTime() - hours(15 - i)),
          source: "container" as const,
          level: "Info" as const,
          message: msg,
        }));
        const agentRows = Array.from({ length: 10 }, (_, i) => ({
          at: new Date(BASE.getTime() - hours(1) + i * 1000),
          source: "agent" as const,
          level: "Info" as const,
          message: msg,
        }));
        yield* insertLogs([...containerRows, ...agentRows]);

        const deleted = yield* pruneLogsBySize(15_000);
        expect(deleted).toBeGreaterThan(0);

        const db = yield* Db;
        const remainingContainer = yield* db
          .select()
          .from(logs)
          .where(eq(logs.source, "container"));
        const remainingAgent = yield* db
          .select()
          .from(logs)
          .where(eq(logs.source, "agent"));
        expect(remainingAgent).toHaveLength(10);
        expect(remainingContainer.length).toBeLessThan(10);
        // Остались самые свежие часы контейнера.
        const remainingAts = remainingContainer
          .map((r) => r.at.getTime())
          .sort((a, b) => a - b);
        expect(remainingAts).toEqual(
          containerRows
            .slice(containerRows.length - remainingContainer.length)
            .map((r) => r.at.getTime()),
        );
      }),
    ));

  it("pruneLogsBySize does nothing when the table is under the limit", () =>
    run(
      Effect.gen(function* () {
        yield* insertLogs([
          {
            at: BASE,
            source: "container",
            level: "Info",
            message: "small",
          },
        ]);
        const deleted = yield* pruneLogsBySize(10_000_000_000);
        expect(deleted).toBe(0);
        const db = yield* Db;
        expect(yield* db.select().from(logs)).toHaveLength(1);
      }),
    ));

  it("insertBootLines stores only lines not yet stored", () =>
    run(
      Effect.gen(function* () {
        const at = (i: number) => new Date(BASE.getTime() + i * 1000);

        const n1 = yield* insertBootLines("sel-x", [
          { at: at(0), message: "a" },
          { at: at(1), message: "b" },
          { at: at(2), message: "b" },
        ]);
        expect(n1).toBe(3);

        const n2 = yield* insertBootLines("sel-x", [
          { at: at(10), message: "a" },
          { at: at(11), message: "b" },
          { at: at(12), message: "b" },
          { at: at(13), message: "b" },
          { at: at(14), message: "c" },
        ]);
        expect(n2).toBe(2);

        const db = yield* Db;
        const rows = yield* db
          .select({ message: logs.message })
          .from(logs)
          .where(eq(logs.cloudServer, "sel-x"));
        const counts = new Map<string, number>();
        for (const row of rows) {
          counts.set(row.message, (counts.get(row.message) ?? 0) + 1);
        }
        expect(counts.get("a")).toBe(1);
        expect(counts.get("b")).toBe(3);
        expect(counts.get("c")).toBe(1);
      }),
    ));

  it("insertBootLines serializes concurrent calls for the same server", () =>
    run(
      Effect.gen(function* () {
        const at = (i: number) => new Date(BASE.getTime() + i * 1000);
        const sameLines = [
          { at: at(0), message: "a" },
          { at: at(1), message: "b" },
        ];

        // Один и тот же опрос консоли, пришедший конкурентно (повтор после
        // таймаута, задвоенный поллер) — без сериализации по advisory-локу
        // оба вызова читают одно и то же количество уже сохранённых строк и
        // оба вставляют "a"/"b", получая дубликаты.
        yield* Effect.all(
          Array.from({ length: 30 }, () =>
            insertBootLines("sel-concurrent", sameLines),
          ),
          { concurrency: "unbounded" },
        );

        const db = yield* Db;
        const rows = yield* db
          .select({ message: logs.message })
          .from(logs)
          .where(eq(logs.cloudServer, "sel-concurrent"));
        const counts = new Map<string, number>();
        for (const row of rows) {
          counts.set(row.message, (counts.get(row.message) ?? 0) + 1);
        }
        expect(counts.get("a")).toBe(1);
        expect(counts.get("b")).toBe(1);
        expect(rows).toHaveLength(2);
      }),
    ));
});
