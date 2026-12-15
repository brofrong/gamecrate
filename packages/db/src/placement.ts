// Допуск игры на воркер: класс, железо, а также шаблон клиента Steam, поддержка
// EGS или активный пакет своей игры.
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
import { currentOwnPackages } from "./ownGamePlaces";
import {
  cloudServers,
  gameRequirements,
  LIVE_CLOUD_STATES,
  ownGames,
  workerClasses,
  workers,
} from "./schema";

/** Минимумы железа игры на слот; `0` — «не важно». */
export type Requirements = {
  readonly minVramBytes: number;
  readonly minRamBytes: number;
  readonly minCpuThreads: number;
};

/**
 * Нулевые требования (не путать с «нет строки в `game_requirements`» — это
 * проверяет вызывающий код) проходят даже без `hardware` (старый агент).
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

/** Нужна точная версия: старым пакетом игра не запустится. */
export const hasPackage = (
  stats: WorkerStats | null,
  pkg: OwnGamePackage,
): boolean =>
  (stats?.ownGames ?? []).some(
    (p) => p.slug === pkg.slug && p.version === pkg.version,
  );

/** Без шаблона клиента Steam Steam-игры на воркере не запустить и не поставить. */
export const hasSteamClient = (versions: WorkerVersions | null): boolean =>
  (versions?.steamClientBuiltAt ?? null) !== null;

/** Поля `egs` нет у старого агента — он принял бы старт или установку EGS за Steam. */
export const hasEgsSupport = (versions: WorkerVersions | null): boolean =>
  versions?.egs === true;

export type WorkerClassRow = {
  readonly id: string;
  readonly name: string;
  readonly rank: number;
};

/**
 * Точка расширения под классы по тарифу: пока все классы по `rank desc`, но
 * вызывающие (планировщик, api) уже идут через неё.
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

/** Свободные слоты не проверяются. */
export type EligibleWorker = {
  readonly id: string;
  readonly rank: number;
  readonly slots: number;
};

/**
 * Игра без строки `game_requirements` — только самый сильный класс, и считается
 * он среди `opts.workerIds`, а не всей таблицы: иначе отключённый мощный воркер
 * держал бы игру недоступной классам, где её есть кому запустить сейчас.
 * Свободные слоты — забота планировщика.
 *
 * Своя игра без строки `own_games` не допустима нигде. Клиент Steam проверяется
 * только для Steam-игр: EGS ставится через Legendary, но требует `hasEgsSupport`.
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
      if (!row || row.version === null) return [];
      ownGamePackage = { slug: row.slug, version: row.version };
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

/** Порог «недавно на связи»: перезапуск агента при деплое не должен пометить игру недоступной. */
export const WORKER_RECENT_MS = 10 * 60 * 1000;

/**
 * Железо берётся с любого готового облачного сервера — у всех один flavor; нет
 * ни одного или у игры нет требований — `true`, судить не по чему. Общая для
 * кнопки «Играть» и спроса облака в оркестраторе, чтобы игрок не встал в
 * очередь, под которую облако не вырастет.
 *
 * Своя игра годна облаку, только пока у неё есть готовый пакет текущей версии и
 * она не удаляется: новый сервер получает копию из S3, а не из `GAMES_DIR` своего сервера.
 */
export const cloudFitsGame = (
  userId: string,
  appId: number,
  classId: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const allowed = yield* allowedClasses(userId);
    if (!allowed.some((c) => c.id === classId)) return false;
    if (
      isOwnAppId(appId) &&
      !(yield* currentOwnPackages()).some((p) => p.appId === appId)
    )
      return false;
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
 * Нет сервера — игрок всё равно встаёт в очередь и ждёт облако. Учётных данных
 * api не видит: их отсутствие оркестратор пишет в статус как `notConfigured`.
 * Готовые облачные серверы не в счёт — их находит `gameAvailable`.
 */
export const cloudCanServe = (
  userId: string,
  appId: number,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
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
 * Только роль `worker`: агент с одной ролью `gamestore` игру не запустит. «На
 * связи» — по `last_seen_at` хаба или `stats_at` монитора, без знания о текущем
 * подключении. Слоты не проверяются: «все заняты» не значит «недоступна».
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
