// Нормы этапов экрана загрузки («обычно ~N») — медианы по отметкам этапов. Кэш в памяти:
// `session.watch` перечитывает сессию каждые ~5 с на игрока.
import {
  type Database,
  Db,
  type InstallStage,
  installStages,
  type SessionStage,
  sessionStages,
} from "@cg/db";
import { EGS_APP_ID_MIN, OWN_APP_ID_MIN } from "@cg/rpc";
import { Clock, Effect } from "effect";

/** PgClient под drizzle: его шаблон `sql` — параметризованный запрос. */
type Sql = Database["$client"];

/**
 * Мс. Нет этапа — замеров меньше `minSamples`, веб подставит свою `STAGE_MS`.
 * `launchTotal` — `computer` → `visible`; у `downloading` нормы нет (там процент).
 */
export type StageNorms = {
  readonly launch: Partial<Record<SessionStage, number>>;
  readonly launchTotal: number | null;
  readonly install: Partial<Record<InstallStage, number>>;
};

/** Сколько последних замеров этапа берётся в медиану (норма следует за ускорениями). */
const window = 50;

/** Меньше замеров — медиана случайна: у игры — берём общую, у всех — нормы нет. */
const minSamples = 5;

/**
 * Индекс `(stage, at desc)` для `lead` не годится (нужны все отметки сессии подряд),
 * так что граница хотя бы не даёт сканируемому окну расти с базой.
 */
const historyDays = 30;

const cacheMs = 60_000;

/** Пустой результат после сбоя: без паузы каждый тик `session.watch` бил бы по больной БД. */
const failureCacheMs = 5_000;

/** Псевдоэтап «весь запуск» в выборке запуска (`visible − computer`). */
const total = "total";

/** Верхняя граница любого диапазона `appId` — выше неё игр не бывает. */
const maxAppId = 2_147_483_647;

/** Steam, EGS и свои игры усредняются раздельно: у каждого пула свои типичные этапы и время. */
const poolRangeOf = (appId: number): readonly [number, number] => {
  if (appId >= OWN_APP_ID_MIN) return [OWN_APP_ID_MIN, maxAppId];
  if (appId >= EGS_APP_ID_MIN) return [EGS_APP_ID_MIN, OWN_APP_ID_MIN - 1];
  return [0, EGS_APP_ID_MIN - 1];
};

type Row = {
  readonly stage: string;
  readonly own_count: number;
  readonly own_ms: number | null;
  readonly all_count: number;
  readonly all_ms: number | null;
};

/**
 * Этап длится до следующей отметки той же сессии: упавший посреди этапа запуск не замер,
 * а пропущенный агентом этап присоединяется к предыдущему. `greatest(0, …)` — на случай
 * обратного шага часов или ручной правки БД. `own_*` — эта игра, `all_*` — её пул.
 */
const launchQuery = (
  sql: Sql,
  appId: number,
  poolMin: number,
  poolMax: number,
) => sql<Row>`
  with marks as (
    select m.stage, m.at, s.app_id,
      lead(m.at) over (partition by m.session_id order by m.at) as next_at
    from session_stage_marks m
    join sessions s on s.id = m.session_id
    where m.at > now() - ${historyDays} * interval '1 day'
  ), samples as (
    select stage, at, app_id,
      greatest(0, extract(epoch from next_at - at)::float8 * 1000) as ms
    from marks
    where next_at is not null
    union all
    select ${total}, c.at, s.app_id,
      greatest(0, extract(epoch from v.at - c.at)::float8 * 1000)
    from session_stage_marks c
    join session_stage_marks v
      on v.session_id = c.session_id and v.stage = 'visible'
    join sessions s on s.id = c.session_id
    where c.stage = 'computer'
      and c.at > now() - ${historyDays} * interval '1 day'
  ), ranked as (
    select stage, ms, app_id = ${appId} as own,
      app_id between ${poolMin} and ${poolMax} as pooled,
      row_number() over (
        partition by stage, app_id between ${poolMin} and ${poolMax} order by at desc
      ) as all_rn,
      row_number() over (
        partition by stage, app_id = ${appId} order by at desc
      ) as own_rn
    from samples
  )
  select stage,
    (count(*) filter (where own and own_rn <= ${window}))::int as own_count,
    round(percentile_cont(0.5) within group (order by ms)
      filter (where own and own_rn <= ${window}))::int as own_ms,
    (count(*) filter (where pooled and all_rn <= ${window}))::int as all_count,
    round(percentile_cont(0.5) within group (order by ms)
      filter (where pooled and all_rn <= ${window}))::int as all_ms
  from ranked
  where (pooled and all_rn <= ${window}) or (own and own_rn <= ${window})
  group by stage`;

/** Только общая норма: игра ставится один раз, своей не набрать. */
const installQuery = (sql: Sql) => sql<Row>`
  with marks as (
    select stage, at,
      lead(at) over (partition by job_id order by at) as next_at
    from install_stage_marks
    where at > now() - ${historyDays} * interval '1 day'
  ), ranked as (
    select stage,
      greatest(0, extract(epoch from next_at - at)::float8 * 1000) as ms,
      row_number() over (partition by stage order by at desc) as all_rn
    from marks
    where next_at is not null and stage <> 'downloading'
  )
  select stage, 0 as own_count, null::int as own_ms,
    count(*)::int as all_count,
    round(percentile_cont(0.5) within group (order by ms))::int as all_ms
  from ranked
  where all_rn <= ${window}
  group by stage`;

const normOf = (row: Row): number | null => {
  if (row.own_count >= minSamples && row.own_ms !== null) return row.own_ms;
  if (row.all_count >= minSamples && row.all_ms !== null) return row.all_ms;
  return null;
};

const isSessionStage = (stage: string): stage is SessionStage =>
  (sessionStages as ReadonlyArray<string>).includes(stage);

const isInstallStage = (stage: string): stage is InstallStage =>
  (installStages as ReadonlyArray<string>).includes(stage);

type LaunchNorms = Pick<StageNorms, "launch" | "launchTotal">;

const emptyLaunch: LaunchNorms = { launch: {}, launchTotal: null };
const emptyInstall: Partial<Record<InstallStage, number>> = {};

const computeLaunch = (appId: number) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [poolMin, poolMax] = poolRangeOf(appId);
    // PgClient, а не `execute`: drizzle 1.0 rc типизирует его массивом, а возвращает `{ rows }`.
    const rows = yield* launchQuery(db.$client, appId, poolMin, poolMax);
    const launch: Partial<Record<SessionStage, number>> = {};
    let launchTotal: number | null = null;
    for (const row of rows) {
      const norm = normOf(row);
      if (norm === null) continue;
      if (row.stage === total) launchTotal = norm;
      else if (isSessionStage(row.stage)) launch[row.stage] = norm;
    }
    return { launch, launchTotal } satisfies LaunchNorms;
  });

const computeInstall = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* installQuery(db.$client);
    const install: Partial<Record<InstallStage, number>> = {};
    for (const row of rows) {
      const norm = normOf(row);
      if (norm !== null && isInstallStage(row.stage)) install[row.stage] = norm;
    }
    return install;
  });

interface CacheEntry<A> {
  readonly until: number;
  readonly value: A;
}

const launchCache = new Map<number, CacheEntry<LaunchNorms>>();

let installCache: CacheEntry<Partial<Record<InstallStage, number>>> | undefined;

/** Для тестов: новая БД — новые нормы. */
export const clearCache = (): void => {
  launchCache.clear();
  installCache = undefined;
};

/**
 * Одновременные промахи посчитают дважды — не страшно. Сбой не выходит наружу: норма лишь
 * украшает экран загрузки и не должна валить `session.start`/`.watch`.
 */
const launchNormsFor = (
  appId: number,
  now: number,
): Effect.Effect<LaunchNorms, never, Db> =>
  Effect.gen(function* () {
    const hit = launchCache.get(appId);
    if (hit !== undefined && hit.until > now) return hit.value;
    const { value, ttl } = yield* computeLaunch(appId).pipe(
      Effect.map((value) => ({ value, ttl: cacheMs })),
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning("Launch stage norms query failed, using none", {
            appId,
            error: String(error),
          }),
          { value: emptyLaunch, ttl: failureCacheMs },
        ),
      ),
    );
    for (const [key, entry] of launchCache) {
      if (entry.until <= now) launchCache.delete(key);
    }
    launchCache.set(appId, { until: now + ttl, value });
    return value;
  });

const installNorms = (
  now: number,
): Effect.Effect<Partial<Record<InstallStage, number>>, never, Db> =>
  Effect.gen(function* () {
    if (installCache !== undefined && installCache.until > now)
      return installCache.value;
    const { value, ttl } = yield* computeInstall().pipe(
      Effect.map((value) => ({ value, ttl: cacheMs })),
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning("Install stage norms query failed, using none", {
            error: String(error),
          }),
          { value: emptyInstall, ttl: failureCacheMs },
        ),
      ),
    );
    installCache = { until: now + ttl, value };
    return value;
  });

export const normsFor = (appId: number): Effect.Effect<StageNorms, never, Db> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const launch = yield* launchNormsFor(appId, now);
    const install = yield* installNorms(now);
    return { ...launch, install } satisfies StageNorms;
  });
