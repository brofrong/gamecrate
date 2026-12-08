// Допуск игры на воркер: классы воркеров, подходит ли железо, какие воркеры
// годятся игре для пользователя (спека §2.1–§2.3), для Steam-игр — собран ли
// на воркере шаблон клиента Steam (спека 2026-11-09 §5), а для своих игр —
// есть ли на воркере активный пакет («Свои игры», спека 2026-11-03).
import {
  isEgsAppId,
  isOwnAppId,
  type OwnGamePackage,
  type WorkerHardware,
  type WorkerStats,
  type WorkerVersions,
} from "@cg/rpc";
import {
  and,
  arrayContains,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  or,
} from "drizzle-orm";
import { Effect } from "effect";
import { loadCloudSettings, loadCloudStatus } from "./cloud";
import { cloudCanCreate } from "./cloudGate";
import { Db } from "./Db";
import {
  cloudServers,
  gameRequirements,
  LIVE_CLOUD_STATES,
  ownGames,
  workerClasses,
  workers,
} from "./schema";

/** Минимумы железа игры на слот (спека §1.2); `0` — «не важно». */
export type Requirements = {
  readonly minVramBytes: number;
  readonly minRamBytes: number;
  readonly minCpuThreads: number;
};

/**
 * Покрывает ли железо воркера требования игры на слот (спека §2.1). Нулевые
 * требования (игра без данных о VRAM/RAM/CPU — не путать с «нет строки в
 * `game_requirements`», это проверяет вызывающий код) проходят всегда, даже
 * без `hardware` (старый агент); иначе `hardware = null` не подходит. `slots
 * < 1` считается как `1` (защита от некорректных данных, не ожидается на
 * практике).
 */
export const fitsRequirements = (
  hardware: WorkerHardware | null,
  slots: number,
  req: Requirements,
): boolean => {
  const zero =
    req.minVramBytes === 0 && req.minRamBytes === 0 && req.minCpuThreads === 0;
  if (zero) return true;
  if (hardware === null) return false;
  const perSlot = slots < 1 ? 1 : slots;
  const vramBytes = hardware.gpus[0]?.memoryBytes ?? 0;
  return (
    vramBytes / perSlot >= req.minVramBytes &&
    hardware.memoryBytes / perSlot >= req.minRamBytes &&
    hardware.cpuThreads / perSlot >= req.minCpuThreads
  );
};

/**
 * Раскатан ли на воркере активный пакет своей игры (`pkg.slug`/`pkg.version`
 * строки `own_games`): ищет точное совпадение в `WorkerStats.ownGames`
 * (`stats = null` или без поля — ничего не раскатано, не годится). Старая
 * версия пакета на воркере не подходит — игра не запустится другим пакетом.
 */
export const hasPackage = (
  stats: WorkerStats | null,
  pkg: OwnGamePackage,
): boolean =>
  (stats?.ownGames ?? []).some(
    (p) => p.slug === pkg.slug && p.version === pkg.version,
  );

/**
 * Собран ли на воркере шаблон клиента Steam (`steamClientBuiltAt` из
 * `agent.connect`, спека 2026-11-09 §5): `versions = null` (агент ещё не
 * подключался) или `steamClientBuiltAt = null` — не собран, Steam-игры там
 * не запустить и не поставить.
 */
export const hasSteamClient = (versions: WorkerVersions | null): boolean =>
  (versions?.steamClientBuiltAt ?? null) !== null;

/**
 * Умеет ли агент воркера игры EGS (`versions.egs` из `agent.connect`, план
 * «Epic Games Store»): поля нет у старого агента — он принял бы старт или
 * установку EGS за Steam, такие воркеры для игр EGS не годятся.
 */
export const hasEgsSupport = (versions: WorkerVersions | null): boolean =>
  versions?.egs === true;

/** Класс воркера в порядке силы (`rank desc`): сильнейший первым. */
export type WorkerClassRow = {
  readonly id: string;
  readonly name: string;
  readonly rank: number;
};

/**
 * Классы, доступные пользователю (спека §2.4) — задел под тарифы: сейчас у
 * пользователя нет тарифа, поэтому возвращаются все классы по `rank desc`.
 * Когда появятся тарифы, здесь будет фильтр по классам тарифа пользователя —
 * планировщик и api, которые вызывают эту функцию, не изменятся.
 */
export const allowedClasses = (
  _userId: string,
): Effect.Effect<ReadonlyArray<WorkerClassRow>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        id: workerClasses.id,
        name: workerClasses.name,
        rank: workerClasses.rank,
      })
      .from(workerClasses)
      .orderBy(desc(workerClasses.rank));
  }).pipe(Effect.orDie);

/** Воркер, годный игре: `rank` его класса, свободные слоты не проверяются. */
export type EligibleWorker = {
  readonly id: string;
  readonly rank: number;
  readonly slots: number;
};

/**
 * Воркеры из `opts.workerIds`, которые годятся игре `appId` для пользователя
 * `userId` (спека §2.1–§2.3): не на обслуживании, класс — в `allowedClasses`,
 * железо подходит. Если у игры нет строки в `game_requirements` — только
 * воркеры самого сильного класса среди допустимых, у которого среди
 * `opts.workerIds` есть хоть один такой воркер (не на обслуживании); это
 * намеренно считается только по `opts.workerIds` (воркеры, которые сейчас
 * подключены/на связи у вызывающего кода), а не по всей таблице `workers` —
 * иначе отключённый мощный воркер держал бы игру недоступной сильным классам,
 * у которых есть кому её запустить прямо сейчас. Свободные слоты не
 * проверяет — это отдельная забота планировщика. Порядок: `rank desc, id asc`.
 *
 * Для своих игр (`isOwnAppId(appId)`, спека 2026-11-03 «Свои игры»): нет
 * строки `own_games` для этого `appId` — игра недопустима нигде (`[]`),
 * иначе кандидаты дополнительно фильтруются `hasPackage` — нужен именно
 * активный пакет (`own_games.slug`/`version`) в `WorkerStats.ownGames`
 * воркера, старая версия на диске не годится.
 *
 * Для Steam-игр кандидат должен иметь собранный шаблон клиента Steam
 * (`workers.versions.steamClientBuiltAt` не `null`, спека 2026-11-09 §5):
 * шаблон у каждого сервера свой, без него ни сессию, ни установку там не
 * запустить; `versions = null` (агент ещё не подключался) — тоже не годится.
 * Своим играм клиент Steam не нужен, для них это не проверяется. Играм EGS
 * (`isEgsAppId`, план «Epic Games Store», задача 10) клиент Steam тоже не
 * нужен — запуск и установка идут через Legendary, а не Steam; зато агент
 * должен уметь EGS (`hasEgsSupport`), иначе сервер для них не годится.
 */
export const eligibleWorkers = (
  userId: string,
  appId: number,
  opts: { readonly workerIds: ReadonlyArray<string> },
): Effect.Effect<ReadonlyArray<EligibleWorker>, never, Db> =>
  Effect.gen(function* () {
    if (opts.workerIds.length === 0) return [];
    const db = yield* Db;
    const allowed = yield* allowedClasses(userId);
    const allowedIds = allowed.map((c) => c.id);
    if (allowedIds.length === 0) return [];

    let ownGamePackage: { slug: string; version: string } | undefined;
    if (isOwnAppId(appId)) {
      const [row] = yield* db
        .select({ slug: ownGames.slug, version: ownGames.version })
        .from(ownGames)
        .where(eq(ownGames.appId, appId));
      if (!row) return [];
      ownGamePackage = row;
    }

    const candidates = yield* db
      .select({
        id: workers.id,
        slots: workers.slots,
        hardware: workers.hardware,
        stats: workers.stats,
        versions: workers.versions,
        rank: workerClasses.rank,
      })
      .from(workers)
      .innerJoin(workerClasses, eq(workers.classId, workerClasses.id))
      .where(
        and(
          inArray(workers.id, opts.workerIds),
          eq(workers.draining, false),
          inArray(workers.classId, allowedIds),
        ),
      );

    const withPackage = ownGamePackage
      ? candidates.filter((w) => hasPackage(w.stats, ownGamePackage!))
      : isEgsAppId(appId)
        ? candidates.filter((w) => hasEgsSupport(w.versions))
        : candidates.filter((w) => hasSteamClient(w.versions));

    const [req] = yield* db
      .select({
        minVramBytes: gameRequirements.minVramBytes,
        minRamBytes: gameRequirements.minRamBytes,
        minCpuThreads: gameRequirements.minCpuThreads,
      })
      .from(gameRequirements)
      .where(eq(gameRequirements.appId, appId));

    const fitting = req
      ? withPackage.filter((w) => fitsRequirements(w.hardware, w.slots, req))
      : strongestClassOnly(withPackage);

    return fitting
      .map((w) => ({ id: w.id, rank: w.rank, slots: w.slots }))
      .sort(
        (a, b) => b.rank - a.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
  }).pipe(Effect.orDie);

/**
 * «Недавно был на связи» — порог давности `last_seen_at`/`stats_at` воркера
 * для расчёта «недоступна» (спека §3): перезапуск агента при деплое не должен
 * на несколько секунд пометить игру недоступной.
 */
export const WORKER_RECENT_MS = 10 * 60 * 1000;

/**
 * Подойдёт ли игре `appId` для пользователя `userId` облачный сервер класса
 * `classId` (итоговое ревью, Important 6): класс среди допустимых
 * пользователю (`allowedClasses`), а если у игры есть строка
 * `game_requirements` и уже есть готовый облачный сервер с известным
 * железом — железо подходит (`fitsRequirements`; у всех облачных серверов
 * один flavor). Железа ещё нет (ни одного готового облачного сервера) или у
 * игры нет требований — `true`: судить не по чему. Общая проверка для
 * `cloudCanServe` (кнопка «Играть») и спроса облака в оркестраторе
 * (`waitingDemand`) — чтобы игрок не встал в очередь, под которую облако не
 * вырастет.
 */
export const cloudFitsGame = (
  userId: string,
  appId: number,
  classId: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const allowed = yield* allowedClasses(userId);
    if (!allowed.some((c) => c.id === classId)) return false;
    const db = yield* Db;
    const [req] = yield* db
      .select({
        minVramBytes: gameRequirements.minVramBytes,
        minRamBytes: gameRequirements.minRamBytes,
        minCpuThreads: gameRequirements.minCpuThreads,
      })
      .from(gameRequirements)
      .where(eq(gameRequirements.appId, appId));
    if (req === undefined) return true;
    const [cloudWorker] = yield* db
      .select({ hardware: workers.hardware, slots: workers.slots })
      .from(cloudServers)
      .innerJoin(workers, eq(cloudServers.workerId, workers.id))
      .where(and(eq(cloudServers.state, "ready"), isNotNull(workers.hardware)))
      .limit(1);
    return (
      cloudWorker === undefined ||
      fitsRequirements(cloudWorker.hardware, cloudWorker.slots, req)
    );
  }).pipe(Effect.orDie);

/**
 * Может ли облако дать место Steam-игре (спека «Автомасштабирование», решение
 * владельца 2026-12-07: «нет сервера — игрок всё равно жмёт „Играть“, встаёт
 * в очередь и ждёт, пока сервер поднимется»). Да, если облачный сервер
 * подойдёт игре (`cloudFitsGame`) и при этом либо уже поднимается
 * (`requested`/`creating`/`booting`), либо облако может создать новый
 * (`cloudCanCreate`; учётные данные api не видит — их отсутствие оркестратор
 * пишет в статус как `notConfigured`) и живых облачных серверов меньше
 * максимума. Готовые облачные серверы здесь не в счёт — подключённый
 * подходящий сервер `gameAvailable` находит и без облака. Свои игры — нет:
 * облако под них не поднимают.
 */
export const cloudCanServe = (
  userId: string,
  appId: number,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    if (isOwnAppId(appId)) return false;
    const settings = yield* loadCloudSettings;
    if (settings.classId === null) return false;
    const db = yield* Db;
    const live = yield* db
      .select({ state: cloudServers.state })
      .from(cloudServers)
      .where(inArray(cloudServers.state, [...LIVE_CLOUD_STATES]));
    const starting = live.some(
      (s) =>
        s.state === "requested" ||
        s.state === "creating" ||
        s.state === "booting",
    );
    if (!starting) {
      const status = yield* loadCloudStatus;
      if (
        !cloudCanCreate(settings, status, true, now) ||
        live.length >= settings.maxServers
      )
        return false;
    }
    return yield* cloudFitsGame(userId, appId, settings.classId);
  }).pipe(Effect.orDie);

/**
 * Доступна ли игра пользователю прямо сейчас (спека §3): среди воркеров с
 * ролью `worker` (планировщик размещает сессии только на них; агент с одной
 * ролью `gamestore` игру не запустит), которые подключены или были на связи
 * за последние `WORKER_RECENT_MS`
 * (`last_seen_at` хаба или `stats_at` монитора — хватает любого из двух; по
 * этим полям, не зная о текущей сетевой подключённости), есть хотя бы один,
 * который годится игре для пользователя (`eligibleWorkers`, §2.1–§2.3, для
 * Steam-игры — с собранным клиентом Steam; без проверки свободного слота — «все подходящие заняты» не значит «недоступна»,
 * это забота планировщика). Такого нет — игра всё равно доступна, если место
 * может дать облако (`cloudCanServe`): игрок встанет в очередь и дождётся
 * облачного сервера.
 */
export const gameAvailable = (
  userId: string,
  appId: number,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const threshold = new Date(now.getTime() - WORKER_RECENT_MS);
    const recent = yield* db
      .select({ id: workers.id })
      .from(workers)
      .where(
        and(
          arrayContains(workers.roles, ["worker"]),
          or(
            gte(workers.lastSeenAt, threshold),
            gte(workers.statsAt, threshold),
          ),
        ),
      );
    const eligible = yield* eligibleWorkers(userId, appId, {
      workerIds: recent.map((w) => w.id),
    });
    if (eligible.length > 0) return true;
    return yield* cloudCanServe(userId, appId, now);
  }).pipe(Effect.orDie);

/**
 * Игра без данных о требованиях (спека §2.3): только воркеры самого сильного
 * класса (наибольший `rank`) среди переданных.
 */
const strongestClassOnly = <W extends { readonly rank: number }>(
  candidates: ReadonlyArray<W>,
): ReadonlyArray<W> => {
  if (candidates.length === 0) return [];
  const strongestRank = candidates.reduce(
    (max, w) => (w.rank > max ? w.rank : max),
    candidates[0]!.rank,
  );
  return candidates.filter((w) => w.rank === strongestRank);
};
