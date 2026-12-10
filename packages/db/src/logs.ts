// Централизованные логи: агент, контейнеры, консоль загрузки облака и
// оркестратор пишут, вкладка «Логи» в админке читает, фоновая задача чистит.
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { Duration, Effect } from "effect";
import type { LogLevelName, LogSource } from "@cg/rpc";
import { Db } from "./Db";
import { logs, type LogRow, type NewLogRow } from "./schema";

/**
 * Доставка «как получится»: ошибка вставки — дефект, ловить ли его, решает
 * логгер вызывающего кода.
 */
export const insertLogs = (
  rows: ReadonlyArray<NewLogRow>,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    if (rows.length === 0) return;
    const db = yield* Db;
    yield* db.insert(logs).values([...rows]);
  }).pipe(Effect.orDie);

export const LOG_RETENTION = Duration.days(30);
/** Короче: контейнерных строк обычно больше всего. */
export const CONTAINER_LOG_RETENTION = Duration.days(7);
export const LOG_SIZE_LIMIT_BYTES = 20 * 1024 ** 3;

/**
 * Чистка может удалить миллионы строк разом; один `DELETE … RETURNING id`
 * собрал бы их в JS-массив и уронил бы по OOM оркестратор (`mem_limit: 256m`) —
 * прямо при старте, то есть в рестарт-луп. Заодно транзакция и WAL малы.
 */
const LOG_PRUNE_BATCH = 50_000;

/**
 * Удалённые строки считает БД (`count(*)` по CTE), а не JS. `where` — только по
 * `logs`: имя таблицы в сыром SQL внутри — буквальный текст. `batchSize` — только
 * для теста, чтобы прогнать несколько итераций без десятков тысяч строк.
 */
export const deleteInBatches = (
  where: SQL,
  batchSize: number = LOG_PRUNE_BATCH,
): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    let total = 0;
    while (true) {
      // drizzle объявляет `db.execute<T>()` как `readonly T[]`, но с
      // `@effect/sql-pg` приходит объект результата node-postgres
      // (`{rowCount, rows, …}`) — тип приводится к фактическому.
      const result = (yield* db.execute<{ readonly count: number }>(sql`
        with d as (
          delete from logs where id in (
            select id from logs where ${where} limit ${batchSize}
          )
          returning 1
        )
        select count(*)::int as count from d
      `)) as unknown as {
        readonly rows: ReadonlyArray<{ readonly count: number }>;
      };
      const count = result.rows[0]?.count ?? 0;
      total += count;
      if (count < batchSize) break;
    }
    return total;
  }).pipe(Effect.orDie);

export const pruneLogs = (now: Date): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const containerBoundary = new Date(
      now.getTime() - Duration.toMillis(CONTAINER_LOG_RETENTION),
    );
    const defaultBoundary = new Date(
      now.getTime() - Duration.toMillis(LOG_RETENTION),
    );
    return yield* deleteInBatches(
      or(
        and(eq(logs.source, "container"), lt(logs.at, containerBoundary))!,
        and(ne(logs.source, "container"), lt(logs.at, defaultBoundary))!,
      )!,
    );
  });

const hourBucket = sql<Date>`date_trunc('hour', ${logs.at})`;
/**
 * Служебные колонки, заголовок кортежа и доля в индексах. Измерено на проде:
 * ≈ 341 Б на строку по `pg_total_relation_size`, из них текст и `fields` ≈ 86 Б.
 * Заниженная оценка запускает чистку слишком поздно, и таблица перерастает лимит.
 */
export const LOG_ROW_OVERHEAD_BYTES = 260;
/**
 * Оценка живых данных: файл таблицы не сжимается после `DELETE` до `VACUUM FULL`,
 * поэтому сколько удалять, решаем по ней, а не по `pg_total_relation_size`.
 */
const rowBytes = sql<number>`(octet_length(${logs.message}) + coalesce(octet_length(${logs.fields}::text), 0) + ${LOG_ROW_OVERHEAD_BYTES})`;
const bucketBytes = sql<number>`sum(${rowBytes})::float8`;
const totalBytes = sql<number>`coalesce(sum(${rowBytes}), 0)::float8`;
const relationSizeBytes = sql<number>`pg_total_relation_size('logs')::float8`;

/** Удаляет самые старые полные часы, пока не наберётся `amount` байт по `rowBytes`. */
const deleteOldestHours = (
  filter: SQL | undefined,
  amount: number,
): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const base = db.select({ hour: hourBucket, bytes: bucketBytes }).from(logs);
    const buckets = yield* filter
      ? base.where(filter).groupBy(hourBucket).orderBy(hourBucket)
      : base.groupBy(hourBucket).orderBy(hourBucket);
    let accumulated = 0;
    let boundary: Date | undefined;
    for (const bucket of buckets) {
      if (accumulated >= amount) break;
      accumulated += bucket.bytes;
      boundary = bucket.hour;
    }
    if (boundary === undefined) return 0;
    // Граница исключает сам найденный час целиком — он уже учтён в `accumulated`.
    const cutoff = new Date(boundary.getTime() + 60 * 60 * 1000);
    const where = filter
      ? and(filter, lt(logs.at, cutoff))!
      : lt(logs.at, cutoff);
    return yield* deleteInBatches(where);
  }).pipe(Effect.orDie);

/**
 * Нужна ли чистка — по физическому размеру; сколько удалять — по живому объёму
 * (`rowBytes`): он не зависит от оверхеда страниц и детерминирован в тестах на
 * маленькой таблице. Цель — `0.9 × limitBytes`: сначала старые часы
 * `container`, не хватило — все источники.
 */
export const pruneLogsBySize = (
  limitBytes: number,
): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const liveTotal = () =>
      Effect.gen(function* () {
        const [row] = yield* db.select({ total: totalBytes }).from(logs);
        return row?.total ?? 0;
      });

    // Агрегат без `group by` даёт ровно одну строку даже на пустой таблице, так
    // что обе величины приходят одним запросом.
    const [row] = yield* db
      .select({ size: relationSizeBytes, total: totalBytes })
      .from(logs);
    const physicalSize = row?.size ?? 0;
    if (physicalSize <= limitBytes) return 0;

    const target = 0.9 * limitBytes;
    let total = row?.total ?? 0;
    if (total <= target) return 0;

    let deleted = yield* deleteOldestHours(
      eq(logs.source, "container"),
      total - target,
    );
    if (deleted > 0) total = yield* liveTotal();
    if (total > target) {
      deleted += yield* deleteOldestHours(undefined, total - target);
    }
    return deleted;
  }).pipe(Effect.orDie);

/** Экранирует `\`, `%`, `_` для буквального поиска подстроки через `ILIKE`. */
const escapeLike = (text: string): string =>
  text.replace(/[\\%_]/g, (ch) => `\\${ch}`);

export type LogQuery = {
  readonly workerId?: string;
  readonly cloudServer?: string;
  readonly sessionId?: string;
  readonly installJobId?: string;
  readonly sources?: ReadonlyArray<LogSource>;
  readonly levels?: ReadonlyArray<LogLevelName>;
  readonly text?: string;
  readonly from: Date;
  readonly to: Date;
  readonly before?: { readonly at: Date; readonly id: number };
  readonly afterId?: number;
  readonly limit: number;
};

/**
 * `cloudServer` ищет и по `cloud_server`, и по `worker_id`: так находятся и
 * строки `boot` сервера, и строки его агента.
 *
 * С `afterId` сортировка по одному `id`, а не `(at, id)`: опоздавшая строка
 * получает больший `id`, но ранний `at`, и при обрезке `limit`'ом выпала бы
 * навсегда — следующий опрос берёт `afterId = max(id)`.
 */
export const queryLogs = (
  q: LogQuery,
): Effect.Effect<
  { readonly rows: ReadonlyArray<LogRow>; readonly hasOlder: boolean },
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const filters: Array<SQL> = [gte(logs.at, q.from), lte(logs.at, q.to)];
    if (q.workerId !== undefined) filters.push(eq(logs.workerId, q.workerId));
    if (q.sessionId !== undefined) {
      filters.push(eq(logs.sessionId, q.sessionId));
    }
    if (q.installJobId !== undefined) {
      filters.push(eq(logs.installJobId, q.installJobId));
    }
    if (q.cloudServer !== undefined) {
      filters.push(
        or(
          eq(logs.cloudServer, q.cloudServer),
          eq(logs.workerId, q.cloudServer),
        )!,
      );
    }
    if (q.sources !== undefined && q.sources.length > 0) {
      filters.push(inArray(logs.source, [...q.sources]));
    }
    if (q.levels !== undefined && q.levels.length > 0) {
      filters.push(inArray(logs.level, [...q.levels]));
    }
    if (q.text !== undefined) {
      filters.push(ilike(logs.message, `%${escapeLike(q.text)}%`));
    }

    if (q.afterId !== undefined) {
      filters.push(gt(logs.id, q.afterId));
      const rows = yield* db
        .select()
        .from(logs)
        .where(and(...filters)!)
        .orderBy(asc(logs.id))
        .limit(q.limit);
      return { rows, hasOlder: false };
    }

    if (q.before !== undefined) {
      const cursor = q.before;
      filters.push(
        or(
          lt(logs.at, cursor.at),
          and(eq(logs.at, cursor.at), lt(logs.id, cursor.id))!,
        )!,
      );
    }

    const page = yield* db
      .select()
      .from(logs)
      .where(and(...filters)!)
      .orderBy(desc(logs.at), desc(logs.id))
      .limit(q.limit + 1);
    const hasOlder = page.length > q.limit;
    const rows = (hasOlder ? page.slice(0, q.limit) : page).reverse();
    return { rows, hasOlder };
  }).pipe(Effect.orDie);

/**
 * Консоль каждый раз читается с начала, поэтому вставляется только разница по
 * мультимножеству `message`: было 2 строки `"b"`, прочитано 3 — добавится одна,
 * со временем последнего совпадения.
 *
 * Advisory-лок по серверу: при READ COMMITTED два одновременных опроса
 * прочитали бы одно количество и вставили бы дубликаты.
 */
export const insertBootLines = (
  cloudServer: string,
  lines: ReadonlyArray<{ readonly at: Date; readonly message: string }>,
): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    if (lines.length === 0) return 0;
    const db = yield* Db;
    return yield* db.transaction((tx) =>
      Effect.gen(function* () {
        yield* tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`logs:boot:${cloudServer}`})::bigint)`,
        );
        const existing = yield* tx
          .select({ message: logs.message })
          .from(logs)
          .where(
            and(eq(logs.cloudServer, cloudServer), eq(logs.source, "boot")),
          );
        const existingCounts = new Map<string, number>();
        for (const row of existing) {
          existingCounts.set(
            row.message,
            (existingCounts.get(row.message) ?? 0) + 1,
          );
        }
        const newOccurrences = new Map<string, Array<Date>>();
        for (const line of lines) {
          const list = newOccurrences.get(line.message);
          if (list) list.push(line.at);
          else newOccurrences.set(line.message, [line.at]);
        }
        const toInsert: Array<NewLogRow> = [];
        for (const [message, occurrences] of newOccurrences) {
          const already = existingCounts.get(message) ?? 0;
          const missing = occurrences.length - already;
          if (missing <= 0) continue;
          for (const at of occurrences.slice(occurrences.length - missing)) {
            toInsert.push({
              at,
              source: "boot",
              level: "Info",
              message,
              cloudServer,
              workerId: cloudServer,
            });
          }
        }
        if (toInsert.length === 0) return 0;
        yield* tx.insert(logs).values(toInsert);
        return toInsert.length;
      }),
    );
  }).pipe(Effect.orDie);
