// Планировщик: сессии из очереди — на свободные слоты подключённых воркеров. Библиотека игр
// своя у каждого сервера: Steam-игра размещается только там, где стоит; там нет места —
// сессия резервирует место на свободном сервере без игры и ждёт установку туда. Облачные
// серверы в общем режиме берут игру из общей библиотеки: версия одна на все такие серверы.
import {
  activeReservation,
  cloudServers,
  cloudWorkerIds,
  currentTariff,
  Db,
  egsGameOf,
  egsNotRunnable,
  eligibleWorkers,
  holdsSlot,
  installJobs,
  isActiveInstallJob,
  LIVE_CLOUD_STATES,
  cloudCanCreate,
  loadCloudSettings,
  loadCloudStatus,
  loadEgsSettings,
  ownGames,
  sessions,
  sharedCloudWorkerIds,
} from "@cg/db";
import {
  egsNotRunnableReason,
  epicDisabledReason,
  epicExchangeFailedReason,
  epicRelinkReason,
  isEgsAppId,
  isOwnAppId,
  type OwnGamePackage,
  type ProfileRef,
  type SharedMount,
  accessDeniedReason,
  STREAM_ACCESS_CAPABILITY,
} from "@cg/rpc";
import { and, eq, inArray, isNotNull, type SQL } from "drizzle-orm";
import {
  Cause,
  DateTime,
  Effect,
  Layer,
  Redacted,
  Result,
  Schedule,
} from "effect";
import { AgentHub, type WorkerInfo } from "../agents/AgentHub";
import { Selectel } from "../cloud/Selectel";
import * as EpicRepo from "../epic/EpicRepo";
import { EpicTokens, exchangeCodeWithin } from "../epic/EpicTokens";
import * as InstallRepo from "../installs/InstallRepo";
import * as SharedLibraryRepo from "../installs/SharedLibraryRepo";
import * as SessionRepo from "../sessions/SessionRepo";
import {
  ownerAdmin,
  ownerFree,
  placeableGame,
  queueOrder,
  SCHEDULER_INTERVAL,
  userBlocked,
  waitingInQueue,
} from "../sessions/queueConditions";
import { SteamLoginSeeds } from "../steamLogin/SteamLoginSeeds";

export {
  ownerFree,
  placeableGame,
  queueOrder,
  SCHEDULER_INTERVAL,
  userBlocked,
  waitingInQueue,
};

/** Наименьший свободный слот `0..slots-1` или `undefined`. */
const lowestFreeSlot = (slots: number, busy: ReadonlySet<number>) => {
  for (let slot = 0; slot < slots; slot++) if (!busy.has(slot)) return slot;
  return undefined;
};

/** Не больше стольких назначений (включая отправки в установку) за проход. */
export const SCHEDULE_BATCH = 20;

/** Назначение одной сессии, уже записанное в БД. */
interface Placement {
  readonly _tag: "Placed";
  readonly session: {
    readonly id: string;
    readonly userId: string;
    readonly appId: number;
    readonly stateSince: Date;
    readonly agentSeenAt: Date | null;
    /** Токен владельца для Selkies, или `null`. */
    readonly streamToken: string | null;
  };
  readonly workerId: string;
  readonly slot: number;
  readonly udpPort: number;
  readonly profile: ProfileRef | null;
  /** Пометка сброса входа Steam пользователя (`SessionRepo.steamLoginResetAt`). */
  readonly steamLoginResetAt: Date | null;
  /** Пакет своей игры; нет поля — обычный запуск Steam. */
  readonly ownGame?: OwnGamePackage;
  /**
   * Аккаунт Epic, которым запускается EGS-игра: `appName` — код приложения
   * каталога EGS, `accountId`/`displayName` — привязанный аккаунт игрока. Код
   * обмена сюда не входит — его берёт `tick`, прямо перед отправкой агенту
   * (`EpicTokens.exchangeCode`, не раньше: код одноразовый и короткоживущий).
   * Нет поля — обычная Steam-игра или своя игра.
   */
  readonly egs?: {
    readonly appName: string;
    readonly accountId: string;
    readonly displayName: string;
  };
  /** Слои общей библиотеки; нет поля — игра из библиотеки сервера. */
  readonly shared?: SharedMount;
}

/**
 * Итог `placeOne`: `Placed` — назначена на воркер; `Installing` — ждёт задачу
 * установки; `Retry` — игру только что установили, или сессию заблокированного
 * пользователя завалили, сессию разберёт следующий `placeOne`; `undefined` —
 * делать нечего (ничего не нашлось, или просмотренные сессии не разместились).
 */
type Outcome =
  | Placement
  | {
      readonly _tag: "Installing";
      readonly sessionId: string;
      readonly jobId: string;
    }
  | { readonly _tag: "Retry" };

/**
 * Игры, у которых есть активная (`queued`/`running`) задача установки (на
 * любом сервере), которую админ попросил отменить (`cancel_requested_at`).
 * `startInstall` (`InstallRepo.lockActiveJob`) мог бы присоединить новую
 * сессию к отменяемой задаче, и она тут же провалилась бы с «Установка
 * отменена администратором». Сессию такой игры, если игра не стоит ни на
 * одном подходящем сервере, оставляем в очереди без установки: новая задача
 * появится, как только отменяемая завершится.
 */
const installCancellingApps = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .selectDistinct({ appId: installJobs.appId })
      .from(installJobs)
      .where(and(isActiveInstallJob, isNotNull(installJobs.cancelRequestedAt)));
    return new Set(rows.map((r) => r.appId));
  });

/** Не больше стольких `queued`-сессий за один проход `placeOne`. */
export const PLACE_SCAN = 50;

/**
 * До `limit` первых по `queueOrder` сессий очереди (`waitingInQueue`) под
 * условием `where` с резервом места (`reservedWorkerId`/`reservedSlot`);
 * `userBlocked` — заблокирован ли пользователь каждой из них.
 * `FOR UPDATE SKIP LOCKED` — параллельный
 * `placeOne` их не увидит и возьмёт следующие; блокировка держится до конца
 * транзакции, так что непомещённые сессии освобождаются сразу после коммита.
 */
const lockQueueHead = (where: SQL, limit = 1) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        id: sessions.id,
        userId: sessions.userId,
        appId: sessions.appId,
        stateSince: sessions.stateSince,
        agentSeenAt: sessions.agentSeenAt,
        reservedWorkerId: sessions.reservedWorkerId,
        reservedSlot: sessions.reservedSlot,
        streamToken: sessions.streamToken,
        userBlocked,
        ownerAdmin,
      })
      .from(sessions)
      .where(and(waitingInQueue, where))
      .orderBy(...queueOrder)
      .limit(limit)
      .for("update", { skipLocked: true });
  });

/**
 * Сессия заблокированного пользователя (`userBlocked`): `Failed` с причиной
 * `accessDeniedReason` вместо установки или размещения; итог `Retry`.
 */
const blockedFailure = (now: Date, sessionId: string) =>
  Effect.gen(function* () {
    const settings = yield* SessionRepo.loadSettings();
    yield* SessionRepo.transition(sessionId, now, settings, (row) =>
      row.state === "queued"
        ? { _tag: "Failed", reason: accessDeniedReason }
        : null,
    );
    yield* Effect.logInfo("Queued session of a blocked user failed", {
      sessionId,
    });
    return { _tag: "Retry" } as const;
  });

/**
 * Сессия EGS-игры, которой не пройти дальше (выключатель, игра не запускается в GameCrate,
 * нет привязки или её нужно обновить): `Failed` с `reason` без обращения к Epic. Итог
 * `Retry` — следующая сессия очереди разбирается в том же проходе.
 */
const egsFailure = (now: Date, sessionId: string, reason: string) =>
  Effect.gen(function* () {
    const settings = yield* SessionRepo.loadSettings();
    yield* SessionRepo.transition(sessionId, now, settings, (row) =>
      row.state === "queued" ? { _tag: "Failed", reason } : null,
    );
    yield* Effect.logInfo("Queued EGS session failed before placement", {
      sessionId,
      reason,
    });
    return { _tag: "Retry" } as const;
  });

/**
 * Воркеры из `workerIds`, где прямо сейчас есть держащая слот сессия игры
 * `appId` (`holdsSlot`, как держащие сессии в `placeOne`): устаревшая копия
 * EGS-игры на таком сервере — ни разместить (копия старая), ни начать
 * обновление (сервер занят самой этой игрой) прямо сейчас.
 */
const workersWithActiveSessionOf = (
  appId: number,
  workerIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    if (workerIds.length === 0) return new Set<string>();
    const db = yield* Db;
    const rows = yield* db
      .select({ workerId: sessions.workerId })
      .from(sessions)
      .where(
        and(
          eq(sessions.appId, appId),
          inArray(sessions.workerId, [...workerIds]),
          holdsSlot,
        ),
      );
    return new Set(
      rows.flatMap((r) => (r.workerId === null ? [] : [r.workerId])),
    );
  });

/**
 * Сессия игры, которой нет в библиотеке ни одного из серверов `eligible`
 * (годные ей подключённые воркеры или один выбранный
 * для новой копии сервер, см. `placeOne`): задача установки — активная этой
 * игры на одном из `eligible` (`lockActiveJob`) или новая `queued` на
 * первом из `targets` с `userId` сессии; `installJobId` и `InstallStarted` (→
 * `installing`). Слот за сессией здесь не держится — резерв места под
 * установку (если нужен) пишет `placeOne`; после установки сессия снова
 * `queued`. `targets` — серверы, куда можно ставить (с ролью `gamestore`,
 * без строки библиотеки этой игры, см. `placeOne`); пусто и активной задачи
 * нет — `undefined`, сессия ждёт в очереди без записи в БД. Задача
 * блокируется до проверки библиотеки: если её как раз завершают, видим уже
 * установленную игру (`Retry`), а не завершённую задачу. `egsCatalogBuild`
 * — у игр EGS версия каталога для новой задачи (`InstallRepo.createJob`).
 *
 * `shared` — серверы с готовой общей библиотекой. Есть такие среди `eligible`/`targets` —
 * сначала задача хранилища этой игры (`lockActiveSharedJob`, на любом сервере), под её
 * блокировкой свежая версия — `Retry`; новая задача на цель из `shared` идёт в хранилище.
 * Локальные задачи ищутся только на серверах вне `shared`. Цель, где уже идёт задача игры
 * другой библиотеки, пропускается: новая упёрлась бы в индекс `(worker_id, app_id)`.
 *
 * Гонка: админская отмена могла закоммититься между `installCancellingApps` в `placeOne` и
 * `lockActiveJob` тут — тогда на блокировке видна отмена, и вместо присоединения к обречённой
 * задаче — `Retry` без записи в БД. Спина нет: к следующему `placeOne` отмену видит и
 * `installCancellingApps`. Экспортируется для теста этой гонки.
 */
export const startInstall = (
  now: Date,
  session: {
    readonly id: string;
    readonly userId: string;
    readonly appId: number;
  },
  eligible: ReadonlyArray<string>,
  targets: ReadonlyArray<string>,
  egsCatalogBuild: string | null = null,
  shared: ReadonlySet<string> = new Set(),
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const local = eligible.filter((id) => !shared.has(id));
    const useShared =
      eligible.some((id) => shared.has(id)) ||
      targets.some((id) => shared.has(id));
    const locked =
      (useShared
        ? yield* SharedLibraryRepo.lockActiveSharedJob(session.appId)
        : undefined) ??
      (yield* InstallRepo.lockActiveJob(session.appId, local));
    const installed = yield* InstallRepo.installedOn(session.appId);
    if (installed.some((workerId) => local.includes(workerId)))
      return { _tag: "Retry" } as const;
    if (
      useShared &&
      (yield* SharedLibraryRepo.freshVersion(
        session.appId,
        egsCatalogBuild,
      )) !== undefined
    )
      return { _tag: "Retry" } as const;
    if (locked !== undefined && locked.cancelRequestedAt !== null)
      return { _tag: "Retry" } as const;
    const installing =
      locked === undefined
        ? yield* InstallRepo.installingOn(session.appId, targets)
        : new Set<string>();
    const target = targets.find((id) => !installing.has(id));
    if (locked === undefined && target === undefined) return undefined;
    const jobId =
      locked?.id ??
      (yield* InstallRepo.createJob(
        target!,
        session.appId,
        session.userId,
        egsCatalogBuild,
        shared.has(target!) ? "shared" : null,
      ));
    yield* db
      .update(sessions)
      .set({ installJobId: jobId })
      .where(eq(sessions.id, session.id));
    const settings = yield* SessionRepo.loadSettings();
    yield* SessionRepo.transition(session.id, now, settings, (row) =>
      row.state === "queued" ? { _tag: "InstallStarted" } : null,
    );
    return { _tag: "Installing", sessionId: session.id, jobId } as const;
  });

/**
 * Обновление устаревшей копии EGS-игры на сервере `workerId`: воркер уже прошёл проверку
 * «не занят активной сессией этой игры» (`workersWithActiveSessionOf`, вызывающий код). В
 * отличие от `startInstall`, не считает существующую строку библиотеки
 * поводом для `Retry` — у EGS «есть строка» и «нужно обновление» не
 * противоречат друг другу, обновление — это и есть установка в уже
 * существующую строку. `egsCatalogBuild` — версия каталога, под которую
 * обновляем (`InstallRepo.createJob`).
 */
const startEgsUpdate = (
  now: Date,
  session: {
    readonly id: string;
    readonly userId: string;
    readonly appId: number;
  },
  workerId: string,
  egsCatalogBuild: string | null,
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const locked = yield* InstallRepo.lockActiveJob(session.appId, [workerId]);
    if (locked !== undefined && locked.cancelRequestedAt !== null)
      return { _tag: "Retry" } as const;
    const jobId =
      locked?.id ??
      (yield* InstallRepo.createJob(
        workerId,
        session.appId,
        session.userId,
        egsCatalogBuild,
      ));
    yield* db
      .update(sessions)
      .set({ installJobId: jobId })
      .where(eq(sessions.id, session.id));
    const settings = yield* SessionRepo.loadSettings();
    yield* SessionRepo.transition(session.id, now, settings, (row) =>
      row.state === "queued" ? { _tag: "InstallStarted" } : null,
    );
    return { _tag: "Installing", sessionId: session.id, jobId } as const;
  });

/**
 * Одна транзакция на один проход: до `PLACE_SCAN` первых по `queueOrder`
 * `queued`-сессий Steam-игр и своих игр, которые можно запустить (`placeableGame`;
 * `FOR UPDATE SKIP LOCKED`) просматриваются по очереди — очередь без затора: сессия,
 * которой сейчас некуда, не держит следующие. Занятые слоты — держащие слот
 * сессии (`holdsSlot`) и действующие резервы мест других сессий (`activeReservation`).
 * `shared` — облачные серверы общего режима (`sharedCloudWorkerIds`), чей агент сообщил
 * готовую общую библиотеку; остальные серверы общего режима в проходе не участвуют.
 * Для каждой сессии:
 *
 * 1. Пользователь заблокирован админом — сессия валится с
 *    `accessDeniedReason` (`blockedFailure`), итог `Retry`.
 * 2. `eligible = eligibleWorkers(userId, appId, { workerIds: candidates })`
 *    (подключённые воркеры с ролью `worker`; классы и железо; для Steam-игры —
 *    собранный клиент Steam, для своей игры — раскатанный пакет, `hasPackage`).
 *    Пусто — следующая сессия (резерв места, если был, снимается: его сервер ей
 *    больше не годится).
 * 3. Своя игра: строка `own_games` под `FOR SHARE`, пропавшая, без версии,
 *    удаляемая или непубликованная у не-админа (`ownerAdmin`) — следующая сессия;
 *    иначе её размещают на первом из `eligible` со свободным слотом. Своя игра
 *    никогда не уходит в установку.
 * 4. Steam-игра — библиотека сервера: `installed` — серверы, где игра стоит и
 *    не удаляется (`InstallRepo.installedOn`, строки под `FOR SHARE` — api
 *    помечает удаление под `FOR UPDATE` и проверяет сессии этого сервера: либо
 *    мы видим пометку, либо api видит нашу сессию). Серверы из `shared` своей
 *    библиотеки не считают: игра стоит на всех них сразу, если в хранилище есть
 *    свежая версия (`freshVersion`, у EGS — под текущую сборку каталога; под
 *    `FOR SHARE` по той же причине). Размещение на них пишет `sharedVersionId`, а
 *    `Placement.shared` несёт слои версии.
 *    a. У сессии резерв (`reservedWorkerId`/`reservedSlot`), его сервер в
 *       `eligible` и игра там стоит — размещение на зарезервированном слоте
 *       (слот вдруг держит другая сессия — ждём). Игры там нет, но идёт
 *       задача установки этой игры на нём (для сервера из `shared` — задача
 *       хранилища на любом сервере) — присоединиться к ней
 *       (`startInstall`; отменяемая — ждём). Иначе резерв снимается, и
 *       сессия идёт по шагам b–d.
 *    b. Свободный слот на сервере из `eligible`, где игра стоит: сначала свои
 *       серверы, затем облачные (`cloudWorkerIds`) — размещение.
 *    c. Установку игры не отменяет админ (`installCancellingApps`) и есть
 *       сервер из `eligible` с ролью `gamestore`, без строки этой игры
 *       (удаляемой тоже; для сервера из `shared` — пока ни одна версия игры
 *       не удаляется) и со свободным слотом (облачные первыми): сессия
 *       резервирует его наименьший свободный слот, и на этом сервере
 *       начинается установка (`startInstall` только с ним — копия на каждый
 *       сервер, где игра нужна; к задачам на других серверах не
 *       присоединяемся, кроме задачи хранилища: она одна на игру, и вторая
 *       сессия резервирует свой сервер и ждёт её). Устаревшая общая версия
 *       EGS-игры не обновляется, а ставится заново в хранилище.
 *       После установки сессия снова `queued` и по шагу a
 *       запускается на своём слоте, даже если раньше освободился сервер, где
 *       игра уже стояла (место не меняем: проще и предсказуемо).
 *    d. Иначе: игра стоит на каком-то сервере из `eligible` (все заняты) или
 *       её установку отменяют — сессия ждёт (облаку она — спрос на сервер).
 *       Игры нет ни на одном (на серверах вне `eligible` — не на связи, на
 *       обслуживании, слабых — она не в счёт) — `startInstall` без резерва:
 *       присоединиться к активной задаче на одном из `eligible` или завести
 *       новую на первом занятом `gamestore`-сервере без строки этой игры.
 *       Таких серверов нет — сессия ждёт.
 *
 * Слот — наименьший свободный. Просмотренные, но не размещённые сессии
 * остаются заблокированными только до конца транзакции — следующий проход их
 * не пропустит. Размещение — `workerId`, `slot`, `state = 'starting'`,
 * `stateSince = agentSeenAt = now`, резерв обнуляется, и коммит; профиль и
 * пометка сброса входа Steam читаются в той же транзакции: сбой чтения
 * откатывает размещение, а не оставляет его без команды. Своя игра не входит
 * в Steam — пометка сброса входа для неё не читается (`steamLoginResetAt:
 * null` без запроса), `Placement.ownGame` несёт её пакет (`slug`/`version`).
 */
const placeOne = (now: Date, connected: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const hub = yield* AgentHub;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const queued = yield* lockQueueHead(placeableGame, PLACE_SCAN);
        if (queued.length === 0) return undefined;
        const cancelling = yield* installCancellingApps();
        const cloud = yield* cloudWorkerIds();
        const sharedMode = yield* sharedCloudWorkerIds();
        const shared = new Set(
          [...sharedMode].filter(
            (id) => hub.info(id)?.sharedLibrary === "ready",
          ),
        );
        // Без общей библиотеки серверу общего режима негде взять игру: своей библиотеки у него
        // для этого нет, а установка ушла бы мимо хранилища.
        const candidates = connected.filter(
          (id) => !sharedMode.has(id) || shared.has(id),
        );

        const held =
          candidates.length === 0
            ? []
            : yield* db
                .select({ workerId: sessions.workerId, slot: sessions.slot })
                .from(sessions)
                .where(
                  and(inArray(sessions.workerId, [...candidates]), holdsSlot),
                );
        const reservations =
          candidates.length === 0
            ? []
            : yield* db
                .select({
                  sessionId: sessions.id,
                  workerId: sessions.reservedWorkerId,
                  slot: sessions.reservedSlot,
                })
                .from(sessions)
                .where(
                  and(
                    inArray(sessions.reservedWorkerId, [...candidates]),
                    activeReservation,
                  ),
                );
        /** Слоты воркера, которые держат сессии (`holdsSlot`). */
        const heldOf = (workerId: string) =>
          new Set(
            held.flatMap((t) =>
              t.workerId === workerId && t.slot !== null ? [t.slot] : [],
            ),
          );
        /** Слоты, занятые для сессии `sessionId`: держат или резервируют другие. */
        const busyOf = (workerId: string, sessionId: string) => {
          const busy = heldOf(workerId);
          for (const r of reservations)
            if (
              r.workerId === workerId &&
              r.sessionId !== sessionId &&
              r.slot !== null
            )
              busy.add(r.slot);
          return busy;
        };
        /** Наименьший свободный для сессии слот воркера или `undefined`. */
        const freeSlotOf = (workerId: string, sessionId: string) => {
          const info = hub.info(workerId);
          if (info === undefined) return undefined;
          const slot = lowestFreeSlot(info.slots, busyOf(workerId, sessionId));
          return slot === undefined ? undefined : { info, slot };
        };
        /** Свои серверы, затем облачные (порядок внутри групп — как в `ids`). */
        const ownFirst = (ids: ReadonlyArray<string>) => [
          ...ids.filter((id) => !cloud.has(id)),
          ...ids.filter((id) => cloud.has(id)),
        ];
        /** Снять резерв места сессии. */
        const dropReservation = (sessionId: string) =>
          db
            .update(sessions)
            .set({ reservedWorkerId: null, reservedSlot: null })
            .where(eq(sessions.id, sessionId));

        for (const session of queued) {
          if (session.userBlocked)
            return yield* blockedFailure(now, session.id);

          // Игра EGS: выключатель, запускаемость в GameCrate и привязка аккаунта проверяются до
          // Steam-пути и без обращения к Epic.
          let egsInfo: Placement["egs"];
          let egsBuildVersion: string | null = null;
          if (isEgsAppId(session.appId)) {
            const egsSettings = yield* loadEgsSettings;
            if (!egsSettings.enabled)
              return yield* egsFailure(now, session.id, epicDisabledReason);
            const gameRow = yield* egsGameOf(session.appId);
            const notRunnable =
              gameRow === undefined
                ? egsNotRunnableReason
                : egsNotRunnable(gameRow);
            if (notRunnable !== null)
              return yield* egsFailure(now, session.id, notRunnable);
            const account = yield* EpicRepo.accountOf(session.userId);
            if (account === undefined || account.state === "relink")
              return yield* egsFailure(now, session.id, epicRelinkReason);
            egsInfo = {
              appName: gameRow!.appName,
              accountId: account.accountId,
              displayName: account.displayName,
            };
            egsBuildVersion = gameRow!.buildVersion;
          }

          const freshShared =
            shared.size > 0 && !isOwnAppId(session.appId)
              ? yield* SharedLibraryRepo.freshVersion(
                  session.appId,
                  egsInfo !== undefined ? egsBuildVersion : undefined,
                )
              : undefined;

          /**
           * Размещение на `workerId`/`slot` (резерв сессии обнуляется). На сервер из `shared`
           * Steam- и EGS-игры размещаются только со свежей версией (`installed`, ниже).
           */
          const place = (
            workerId: string,
            slot: number,
            info: WorkerInfo,
            ownGame?: OwnGamePackage,
          ) =>
            Effect.gen(function* () {
              const version =
                ownGame === undefined && shared.has(workerId)
                  ? freshShared
                  : undefined;
              yield* db
                .update(sessions)
                .set({
                  state: "starting",
                  stateSince: now,
                  workerId,
                  slot,
                  agentSeenAt: now,
                  reservedWorkerId: null,
                  reservedSlot: null,
                  sharedVersionId: version?.id ?? null,
                })
                .where(eq(sessions.id, session.id));
              const profile = yield* SessionRepo.profileOf(session.userId);
              // Своя игра и игра EGS не входят в Steam — ни читать, ни
              // сбрасывать их вход не нужно (ниже, в `tick`, это и держит
              // `steamLogin: null`).
              const steamLoginResetAt =
                ownGame === undefined && egsInfo === undefined
                  ? yield* SessionRepo.steamLoginResetAt(session.userId)
                  : null;
              return {
                _tag: "Placed",
                session,
                workerId,
                slot,
                udpPort: info.udpPortBase + slot,
                profile,
                steamLoginResetAt,
                ...(ownGame !== undefined && { ownGame }),
                ...(egsInfo !== undefined && { egs: egsInfo }),
                ...(version !== undefined && {
                  shared: SharedLibraryRepo.mountOf(version),
                }),
              } satisfies Placement;
            });

          let eligible = (yield* eligibleWorkers(
            session.userId,
            session.appId,
            { workerIds: candidates },
          )).map((w) => w.id);

          // EGS: установленной считается копия с `buildId === egs_games.buildVersion` или
          // поставленная под эту же версию каталога (`egsCatalogBuild`): legendary ставит
          // последнюю сборку Epic, она бывает новее каталога до синхронизации, и без этого каждый
          // запуск ставил бы пустое обновление. `buildVersion` не задан — годится любая копия.
          // Сервер с устаревшей копией, занятый сессией этой же игры, в этом проходе не годится:
          // ни обновить, ни разместить.
          const egsBuilds =
            egsInfo !== undefined
              ? yield* InstallRepo.installedBuilds(session.appId)
              : undefined;
          const egsIsFresh = (id: string) => {
            const copy = egsBuilds?.get(id);
            return (
              copy !== undefined &&
              (egsBuildVersion === null ||
                copy.buildId === egsBuildVersion ||
                copy.egsCatalogBuild === egsBuildVersion)
            );
          };
          // Своя копия на сервере из `shared` не в счёт: игру там берут из хранилища, и
          // устаревшая общая версия ведёт к новой установке туда, а не к обновлению копии.
          const egsIsStale = (id: string) =>
            !shared.has(id) && egsBuilds?.has(id) === true && !egsIsFresh(id);
          if (egsBuilds !== undefined) {
            const stale = eligible.filter(egsIsStale);
            if (stale.length > 0) {
              const busy = yield* workersWithActiveSessionOf(
                session.appId,
                stale,
              );
              if (busy.size > 0)
                eligible = eligible.filter((id) => !busy.has(id));
            }
          }

          if (eligible.length === 0) {
            // Резерв на сервер, который сессии больше не годится, не держит
            // его (в том числе от удаления облачного сервера).
            if (session.reservedWorkerId !== null)
              yield* dropReservation(session.id);
            continue;
          }

          if (isOwnAppId(session.appId)) {
            const [row] = yield* db
              .select({
                slug: ownGames.slug,
                version: ownGames.version,
                published: ownGames.published,
                deletingAt: ownGames.deletingAt,
              })
              .from(ownGames)
              .where(eq(ownGames.appId, session.appId))
              .for("share");
            if (
              row === undefined ||
              row.version === null ||
              row.deletingAt !== null ||
              (!row.published && !session.ownerAdmin)
            )
              continue;
            const ownGame = { slug: row.slug, version: row.version };
            for (const workerId of eligible) {
              const free = freeSlotOf(workerId, session.id);
              if (free !== undefined)
                return yield* place(workerId, free.slot, free.info, ownGame);
            }
            continue;
          }

          const eligibleShared = eligible.filter((id) => shared.has(id));
          const installed = new Set([
            ...(egsBuilds === undefined
              ? yield* InstallRepo.installedOn(session.appId)
              : eligible.filter((id) => egsIsFresh(id))
            ).filter((id) => !shared.has(id)),
            ...(freshShared !== undefined ? eligibleShared : []),
          ]);

          // a. Резерв места.
          const reservedOn = session.reservedWorkerId;
          const reservedSlot = session.reservedSlot;
          if (reservedOn !== null) {
            const info = eligible.includes(reservedOn)
              ? hub.info(reservedOn)
              : undefined;
            if (
              info !== undefined &&
              reservedSlot !== null &&
              reservedSlot < info.slots
            ) {
              if (installed.has(reservedOn)) {
                if (heldOf(reservedOn).has(reservedSlot)) continue;
                return yield* place(reservedOn, reservedSlot, info);
              }
              const job = shared.has(reservedOn)
                ? yield* SharedLibraryRepo.lockActiveSharedJob(session.appId)
                : yield* InstallRepo.lockActiveJob(session.appId, [reservedOn]);
              if (job !== undefined) {
                if (job.cancelRequestedAt !== null) continue;
                const outcome = yield* startInstall(
                  now,
                  session,
                  [reservedOn],
                  [reservedOn],
                  egsBuildVersion,
                  shared,
                );
                if (outcome === undefined) continue;
                return outcome as Outcome;
              }
            }
            yield* dropReservation(session.id);
          }

          // b. Свободный слот там, где игра стоит: свои серверы первыми.
          const withGame = eligible.filter((id) => installed.has(id));
          for (const workerId of ownFirst(withGame)) {
            const free = freeSlotOf(workerId, session.id);
            if (free !== undefined)
              return yield* place(workerId, free.slot, free.info);
          }

          // Установку отменяет админ — ждём в очереди без записи в БД: присоединение к
          // отменяемой задаче тут же провалилось бы её отменой (см. `startInstall`). Проверка
          // стоит перед обоими путями (обновление EGS и «c»): иначе `startEgsUpdate` вернула бы
          // `Retry` без записи, и следующий `placeOne` снова выбрал бы эту же сессию, застопорив
          // очередь.
          if (cancelling.has(session.appId)) continue;

          // EGS: обновление устаревшей копии вместо новой установки с нуля —
          // нашёлся воркер со старой сборкой, который прошёл проверку выше
          // (не занят активной сессией этой же игры). Как и `startInstall`,
          // любой итог (`Installing` или `Retry`, например отменяемая
          // задача) завершает этот проход `placeOne`.
          if (egsBuilds !== undefined) {
            const staleWorker = eligible.find(egsIsStale);
            if (staleWorker !== undefined)
              return (yield* startEgsUpdate(
                now,
                session,
                staleWorker,
                egsBuildVersion,
              )) as Outcome;
          }

          // c. Новая копия на свободный сервер с резервом места.
          const inLibrary = new Set(
            yield* InstallRepo.libraryWorkersOf(session.appId),
          );
          const sharedDeleting =
            eligibleShared.length > 0 &&
            (yield* SharedLibraryRepo.hasDeletingVersion(session.appId));
          const gamestores = eligible.filter(
            (id) =>
              (shared.has(id) ? !sharedDeleting : !inLibrary.has(id)) &&
              (hub.info(id)?.roles.includes("gamestore") ?? false),
          );
          const cloudFirst = [
            ...gamestores.filter((id) => cloud.has(id)),
            ...gamestores.filter((id) => !cloud.has(id)),
          ];
          for (const target of cloudFirst) {
            const free = freeSlotOf(target, session.id);
            if (free === undefined) continue;
            const outcome = yield* startInstall(
              now,
              session,
              [target],
              [target],
              egsBuildVersion,
              shared,
            );
            if (outcome === undefined) continue;
            if (outcome._tag === "Installing")
              yield* db
                .update(sessions)
                .set({ reservedWorkerId: target, reservedSlot: free.slot })
                .where(eq(sessions.id, session.id));
            return outcome as Outcome;
          }

          // d. Свободного места нет: игра где-то стоит — ждём; нигде нет —
          // при росте облака ждать сервер, иначе установка на занятый без резерва.
          if (withGame.length > 0) continue;
          // Если облако может вырасти, сессия ждёт в очереди (спрос на сервер);
          // иначе устанавливаем на занятый `gamestore`: облако отключено, в
          // максимуме или сейчас не создаст сервер (`cloudCanCreate`: пауза,
          // ошибка доступа/квоты, нет образа/класса/региона или учётных данных).
          const cloudSettings = yield* loadCloudSettings;
          const cloudStatus = yield* loadCloudStatus;
          const selectel = yield* Selectel;
          if (
            cloudCanCreate(cloudSettings, cloudStatus, selectel.configured, now)
          ) {
            const liveRows = yield* db
              .select({ state: cloudServers.state })
              .from(cloudServers)
              .where(inArray(cloudServers.state, LIVE_CLOUD_STATES));
            if (liveRows.length < cloudSettings.maxServers) continue;
          }
          const outcome = yield* startInstall(
            now,
            session,
            eligible,
            gamestores,
            egsBuildVersion,
            shared,
          );
          if (outcome === undefined) continue;
          return outcome as Outcome;
        }
        return undefined;
      }),
    );
  });

/**
 * Агент не принял StartSession: вернуть сессию в очередь (прежние `stateSince`
 * и `agentSeenAt`), если её за это время никто не трогал.
 */
const unplace = (placement: Placement) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(sessions)
      .set({
        state: "queued",
        stateSince: placement.session.stateSince,
        agentSeenAt: placement.session.agentSeenAt,
        workerId: null,
        slot: null,
        sharedVersionId: null,
      })
      .where(
        and(
          eq(sessions.id, placement.session.id),
          eq(sessions.state, "starting"),
          eq(sessions.workerId, placement.workerId),
        ),
      );
  });

/**
 * Один проход планировщика: по одной сессии за транзакцию (`placeOne`), не
 * больше `SCHEDULE_BATCH` за проход. Сессии размещаются только на агентах с
 * ролью `worker`. StartSession (`udpPort = udpPortBase + slot`) уходит после
 * коммита, поэтому сбой не откатит уже отправленные команды. Есть пометка
 * сброса входа Steam — посеянный раньше неё вход забывается (`clearOlderThan`),
 * а команда несёт `steamLoginResetAt` (ISO); пометки нет — поля в команде нет.
 * Своя игра (`placement.ownGame`) не входит в Steam: `steamLoginResetAt` для
 * неё всегда `null` (`placeOne` его не читал), `seeds.get` не вызывается —
 * команда несёт `steamLogin: null` и `ownGame` вместо обычного Steam-входа.
 * `send` вернул `false` — сессия возвращается в `queued` (`unplace`), а воркер
 * до конца прохода не используется. Если процесс упадёт между коммитом и
 * отправкой, сессия останется `starting` без агента и её завершит таймаут
 * агента (90 с от `agentSeenAt = now`).
 */
export const tick = (now: Date) =>
  Effect.gen(function* () {
    const hub = yield* AgentHub;
    const seeds = yield* SteamLoginSeeds;
    const epic = yield* EpicTokens;
    let candidates = [...hub.connected()].filter(
      (id) => hub.info(id)?.roles.includes("worker") ?? false,
    );
    let placed = 0;
    while (placed < SCHEDULE_BATCH) {
      const placement = yield* placeOne(now, candidates);
      if (placement === undefined) return;
      if (placement._tag !== "Placed") {
        placed++;
        if (placement._tag === "Installing")
          yield* Effect.logInfo("Session waits for game install", {
            sessionId: placement.sessionId,
            jobId: placement.jobId,
          });
        continue;
      }
      const {
        session,
        workerId,
        slot,
        udpPort,
        profile,
        steamLoginResetAt,
        ownGame,
        egs,
        shared,
      } = placement;

      // Код обмена Epic — перед самой отправкой: он одноразовый и короткоживущий. Неудача —
      // провал без повтора: `relink` или отвязка после размещения (`notLinked`) — нужна новая
      // привязка, иначе (и при превышении `LAUNCH_EXCHANGE_TIMEOUT`) — недоступность Epic.
      let exchangeCode: Redacted.Redacted<string> | undefined;
      if (egs !== undefined) {
        const code = yield* exchangeCodeWithin(epic, session.userId).pipe(
          Effect.result,
        );
        if (Result.isFailure(code)) {
          const reason =
            code.failure.kind === "relink" || code.failure.kind === "notLinked"
              ? epicRelinkReason
              : epicExchangeFailedReason;
          const settings = yield* SessionRepo.loadSettings();
          yield* SessionRepo.transition(session.id, now, settings, (row) =>
            row.state === "starting" ? { _tag: "Failed", reason } : null,
          );
          placed++;
          yield* Effect.logWarning(
            "EGS exchange code failed, session failed without retry",
            { sessionId: session.id, kind: code.failure.kind },
          );
          continue;
        }
        exchangeCode = code.success;
      }

      // Токен владельца — только агенту со способностью stream-access: старый агент поле
      // игнорирует, но токен лишний раз не раскрываем.
      const hasStreamAccess = (hub.info(workerId)?.capabilities ?? []).includes(
        STREAM_ACCESS_CAPABILITY,
      );
      // Вход, посеянный до сброса админом, устарел: не отправляем и забываем.
      // Своя игра и игра EGS не входят в Steam (`steamLoginResetAt` для них
      // всегда `null`, см. `placeOne`) — эта ветка для них не выполняется.
      if (steamLoginResetAt !== null)
        yield* seeds.clearOlderThan(session.userId, steamLoginResetAt);
      // Своя игра и игра EGS не читают посеянный вход Steam — он им не нужен.
      const steamLogin =
        ownGame === undefined && egs === undefined
          ? yield* seeds.get(session.userId)
          : null;
      const display = yield* SessionRepo.displaySizeFor(session.userId, now);
      // Тариф читается отдельно от `displaySizeFor` (своя проверка потолка
      // разрешения там) — здесь нужен только потолок битрейта.
      const tariff = yield* currentTariff(session.userId, now);
      const sent = yield* hub.send(workerId, {
        _tag: "StartSession",
        sessionId: session.id,
        userId: session.userId,
        appId: session.appId,
        slot,
        udpPort,
        profile,
        steamLogin,
        display,
        maxBitrateMbps: tariff.maxBitrateMbps,
        ...(steamLoginResetAt !== null && {
          steamLoginResetAt: steamLoginResetAt.toISOString(),
        }),
        ...(ownGame !== undefined && { ownGame }),
        ...(egs !== undefined && {
          egs: {
            appName: egs.appName,
            exchangeCode: exchangeCode!,
            accountId: egs.accountId,
            displayName: egs.displayName,
          },
        }),
        ...(session.streamToken !== null &&
          hasStreamAccess && {
            streamToken: Redacted.make(session.streamToken),
          }),
        ...(shared !== undefined && { shared }),
      });
      if (sent) {
        placed++;
        yield* Effect.logInfo("Session scheduled", {
          sessionId: session.id,
          workerId,
          slot,
          udpPort,
        });
      } else {
        yield* unplace(placement);
        // Агент отключился между проверкой и отправкой — в этом проходе не трогаем.
        candidates = candidates.filter((id) => id !== workerId);
        yield* Effect.logWarning(
          "StartSession not delivered, session stays queued",
          { sessionId: session.id, workerId },
        );
      }
    }
  });

/** Сбои прохода логируются и не останавливают цикл. */
export const layer: Layer.Layer<
  never,
  never,
  Db | AgentHub | SteamLoginSeeds | Selectel | EpicTokens
> = Layer.effectDiscard(
  DateTime.nowAsDate.pipe(
    Effect.flatMap(tick),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logError("Scheduler tick failed", Cause.pretty(cause)),
    ),
    Effect.repeat(Schedule.spaced(SCHEDULER_INTERVAL)),
    Effect.forkScoped,
  ),
);
