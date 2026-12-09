// Запись, выборка и очистка централизованных логов (спека 2026-12-07 «Логи в
// админке», задача 2): агент, Steam/контейнеры, консоль загрузки облачных
// серверов и оркестратор пишут сюда через `insertLogs`/`insertBootLines`,
// вкладка «Логи» в админке читает через `queryLogs`, фоновая задача чистит
// через `pruneLogs`/`pruneLogsBySize`.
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
 * Пишет строки лога одной вставкой; пустой массив — без запроса к БД (его
 * часто вызывают с результатом фильтрации/дедупликации, который может
 * оказаться пустым, например `insertBootLines`). Доставка — «как получится»
 * (спека): ошибки вставки превращаются в дефект, а не останавливают
 * агента/оркестратор — решение, ловить ли дефект, остаётся за вызывающим
 * кодом логгера.
 */
export const insertLogs = (
  rows: ReadonlyArray<NewLogRow>,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    if (rows.length === 0) return;
    const db = yield* Db;
    yield* db.insert(logs).values([...rows]);
  }).pipe(Effect.orDie);

/** Срок хранения строк, кроме `container` (спека §«Порядок»). */
export const LOG_RETENTION = Duration.days(30);
/** Срок хранения строк `source: "container"` — короче, их обычно больше всего. */
export const CONTAINER_LOG_RETENTION = Duration.days(7);
/** Предел суммарного объёма таблицы логов, после которого включается чистка по размеру. */
export const LOG_SIZE_LIMIT_BYTES = 20 * 1024 ** 3;

/**
 * Строк за один `DELETE` (итоговое ревью, Important I2): первая чистка после
 * деплоя, после долгого простоя или чистка по размеру целыми часами может
 * удалить миллионы строк за раз. `DELETE … RETURNING id` в одном запросе
 * собирал бы все удалённые id в JS-массив — на оркестраторе с `mem_limit:
 * 256m` (`deploy/compose.main.yaml`) это десятки-сотни МБ и риск OOM прямо
 * при старте (`LogPruner` чистит сразу), а значит и рестарт-луп. Транзакция
 * и WAL одного батча тоже остаются маленькими.
 */
const LOG_PRUNE_BATCH = 50_000;

/**
 * Удаляет все строки, подходящие под `where`, пачками по `batchSize`
 * (по умолчанию `LOG_PRUNE_BATCH`): `DELETE … WHERE id IN (SELECT id …
 * LIMIT batch)` в цикле, пока очередной батч не окажется меньше полного
 * размера. Число удалённых строк считает сама БД (`count(*)` по CTE `d`),
 * а не `rows.length` в JS — на любом размере батча. `where` — всегда по
 * `logs`, так что ссылка на имя таблицы внутри — безопасный буквальный
 * текст (как в `relationSizeBytes` выше). `batchSize` — параметр только
 * для теста (прогнать цикл в несколько итераций без вставки десятков тысяч
 * строк); `pruneLogs`/`pruneLogsBySize` всегда используют значение по умолчанию.
 */
export const deleteInBatches = (
  where: SQL,
  batchSize: number = LOG_PRUNE_BATCH,
): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    let total = 0;
    while (true) {
      // `db.execute<T>()` объявлен как `readonly T[]` (`EffectPgQueryResultHKT`
      // в drizzle-orm@1.0.0-rc.4), но на практике для `@effect/sql-pg` вызов
      // возвращает исходный объект результата node-postgres — `{command,
      // rowCount, rows, fields, …}`, без `.rows` обратиться к строке нельзя
      // (проверено: `JSON.stringify` вызова `db.execute(sql\`select 1\`)`
      // печатает именно такой объект, а не массив). Приводим тип к тому, что
      // реально приходит, не трогая объявленный тип библиотеки.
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

/**
 * Удаляет строки старше срока хранения: `container` старше
 * `CONTAINER_LOG_RETENTION` (7 дней), всё остальное — старше `LOG_RETENTION`
 * (30 дней). `now` передаётся вызывающим кодом (не `Date.now()` внутри) —
 * чтобы тест и повторный прогон в проде считали от одного и того же момента.
 * Удаляется пачками (`deleteInBatches`) — возвращает суммарное число
 * удалённых строк.
 */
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

/** Час (`date_trunc('hour', at)`), по которому оцениваем живой объём почасово. */
const hourBucket = sql<Date>`date_trunc('hour', ${logs.at})`;
/**
 * Оверхед служебных колонок строки (`id`, `at`, `receivedAt` и т. п.) и её
 * доли в индексах, не считая текста сообщения и `fields` — слагаемое оценки
 * `rowBytes` ниже. Старое значение 150 было угадано, а не измерено: прод
 * 2026-12-09 показал 5,6 МБ на 16 806 строк (`pg_total_relation_size`) ≈
 * 340 Б/строку целиком, то есть реальный оверхед — порядка 350–400 Б, а не
 * 150. Заниженная константа копила отставание чистки от роста таблицы:
 * `pruneLogsBySize` считала живые данные меньше, чем они были на самом деле,
 * и срабатывала позже, чем нужно — таблица перерастала `LOG_SIZE_LIMIT_BYTES`
 * примерно в 1,5 раза, прежде чем чистка догоняла её.
 */
export const LOG_ROW_OVERHEAD_BYTES = 350;
/**
 * Оценка объёма строки на диске (спека, алгоритм `pruneLogsBySize`, шаг 2):
 * байты текста сообщения и JSON-полей плюс `LOG_ROW_OVERHEAD_BYTES` — файл не
 * сжимается после `DELETE`, поэтому решаем по этой оценке живых данных, а не
 * по `pg_total_relation_size`, которая останется прежней до `VACUUM FULL`
 * (она пригодна только для шага 1 — «нужна ли чистка вообще», где физический
 * размер и есть искомая величина).
 */
const rowBytes = sql<number>`(octet_length(${logs.message}) + coalesce(octet_length(${logs.fields}::text), 0) + ${LOG_ROW_OVERHEAD_BYTES})`;
const bucketBytes = sql<number>`sum(${rowBytes})::float8`;
const totalBytes = sql<number>`coalesce(sum(${rowBytes}), 0)::float8`;
/** Физический размер таблицы на диске (шаг 1 алгоритма) — не уменьшается после `DELETE` до `VACUUM FULL`. */
const relationSizeBytes = sql<number>`pg_total_relation_size('logs')::float8`;

/**
 * Удаляет строки `filter` (или все, если `filter` не задан) из самых старых
 * полных часов, пока не наберётся `amount` байт по оценке `rowBytes` —
 * общий шаг алгоритма `pruneLogsBySize` для контейнерных строк и (если их не
 * хватило) для остальных. Возвращает число удалённых строк.
 */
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
 * Чистка по объёму (спека, алгоритм `pruneLogsBySize`):
 * 1. Если `pg_total_relation_size('logs') <= limitBytes` — нечего делать,
 *    физический размер (включая страницы, которые ещё не вернул `DELETE`)
 *    в пределах лимита.
 * 2. Иначе считаем живой объём — сумму оценки `rowBytes` по всем строкам
 *    (не только `container`): так результат не зависит от служебного
 *    оверхеда страниц Postgres и детерминирован в тестах на маленькой
 *    таблице, где физический размер может быть больше `limitBytes` из-за
 *    оверхеда, даже когда живых данных почти нет.
 * 3. Цель — `0.9 × limitBytes`. Пока живой объём больше цели, удаляем самые
 *    старые полные часы: сначала `source = "container"`
 *    (`deleteOldestHours` с фильтром), затем, если не хватило, пересчитываем
 *    живой объём и при необходимости повторяем по всем оставшимся строкам
 *    без фильтра по источнику.
 * Возвращает суммарное число удалённых строк.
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

    // `pg_total_relation_size` — скалярная функция, не агрегат; добавлена в тот
    // же select, что и `totalBytes` (агрегат без `group by`), чтобы получить
    // обе величины одним запросом и одной строкой даже на пустой таблице
    // (агрегат без `group by` всегда даёт ровно одну строку).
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

/** Фильтры и страница вкладки «Логи» в админке (спека §«Выборка»). */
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
 * Выборка логов по фильтрам (все через AND; `cloudServer` ищет и по
 * `cloud_server`, и по `worker_id` — так находятся и строки `boot` самого
 * сервера, и строки агента, который на нём работает). `text` — `ILIKE`
 * подстроки с экранированием служебных символов (буквальный поиск, не маска
 * `LIKE`).
 *
 * Без `afterId`: последние `limit` строк по `(at, id)` (новые снизу), с
 * `before` — строго раньше переданного курсора (для подгрузки более старых
 * страниц). `hasOlder` — выбирается `limit + 1` строк и проверяется, не
 * понадобилась ли лишняя — то есть есть ли ещё более старые строки.
 *
 * С `afterId`: `id > afterId` по возрастанию `id` (итоговое ревью, Important
 * M7 — не `(at, id)`: следующий опрос берёт `afterId = max(id)` среди уже
 * полученных строк, а строка, пришедшая с опозданием, получает больший `id`,
 * но более ранний `at`; при сортировке по `(at, id)` такая строка может
 * оказаться раньше других в той же странице и не попасть в неё при обрезке
 * `limit`'ом, а следующий опрос с `afterId` не старше уже увиденного эту
 * строку не вернёт — строка потеряется. Сортировка по одному `id` такого
 * пробела не допускает: следующая страница всегда начинается ровно с
 * `afterId + 1` по возрастанию `id`. `hasOlder` всегда `false` — это не
 * постраничная подгрузка «вниз», а дозагрузка новых строк.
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
 * Записывает строки консоли загрузки облачного сервера (`source: "boot"`,
 * `level: "Info"`, `cloudServer` и `workerId` = имя сервера). Консоль
 * читается заново с начала при каждом опросе, поэтому `lines` каждый раз
 * содержит уже сохранённые строки — вставляются только те, на сколько
 * текущее чтение больше уже сохранённого для этого сервера по каждому
 * тексту (мультимножество по `message`): если текста `"b"` в базе уже 2, а в
 * новом чтении 3 — добавляется одна строка `"b"` с временем последнего (не
 * первого) совпадения в новом чтении, остальные совпадения — это уже
 * сохранённые строки. Возвращает число вставленных строк.
 *
 * Чтение количества и вставка разницы — одной транзакцией с advisory-локом
 * по `cloudServer` (как `start` в `apps/api/src/steamLogin/SteamLoginRepo.ts`):
 * простая транзакция тут не спасает сама по себе — при READ COMMITTED два
 * конкурентных вызова для одного сервера (повторный опрос после таймаута,
 * пересекающиеся «готов»/«удалён»-перехваты, задвоенный поллер) оба прочитают
 * одно и то же количество уже сохранённых строк, посчитают одну и ту же
 * недостачу и вставят дубликаты. Лок на `hashtext('logs:boot:' || cloudServer)`
 * сериализует такие вызовы для одного сервера; держится до конца транзакции,
 * освобождается сам при commit/rollback; на разные серверы не влияет.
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
