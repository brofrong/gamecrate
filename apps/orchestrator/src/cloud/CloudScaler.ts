// Цикл автомасштабирования облачных GPU-серверов Selectel (план
// «Автомасштабирование», Task 4; спека «Устройство», «Сколько серверов
// нужно», «Удаление», «Сбои и сверка»): раз в 5 с доводит строки
// `cloud_servers` по состояниям (создание → загрузка → готов → на
// обслуживании → удаление), решает `planScale`, сколько серверов создать и
// какие увести на обслуживание, и пишет статус облака для админки. Намерения
// админки приходят только через БД: строки `requested` и `deleteRequestedAt`.
//
// Главное правило — сервер с работой не удаляется никогда: удаление в две
// фазы (пометка «на обслуживании» в одном тике, повторная проверка
// занятости и удаление — в следующем), и непосредственно перед удалением в
// Selectel занятость проверяется ещё раз.
import {
  activeReservation,
  cloudServers,
  Db,
  hasSteamClient,
  LIVE_CLOUD_STATES,
  cloudCanCreate,
  cloudFitsGame,
  loadCloudSettings,
  loadCloudStatus,
  missingConfig,
  saveCloudStatus,
  sessions,
  workerBusy,
  workers,
} from "@cg/db";
import { OWN_APP_ID_MIN } from "@cg/rpc";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  ne,
  not,
} from "drizzle-orm";
import { Cause, DateTime, Duration, Effect, Layer, Schedule } from "effect";
import { AgentHub } from "../AgentHub";
import { OrchestratorConfig } from "../config";
import {
  placeableGame,
  SCHEDULER_INTERVAL,
  userBlocked,
  waitingInQueue,
} from "../Scheduler";
import { holdsSlot } from "../SessionRepo";
import { captureBootConsole } from "./bootConsole";
import {
  type CloudRow,
  contained,
  createServer,
  failCreating,
  failRow,
  isFatal,
  type TickContext,
  teardown,
} from "./cloudRows";
import { planScale } from "./planScale";
import { reconcile } from "./reconcile";
import { Selectel, SelectelError } from "./Selectel";

/** Период цикла автомасштабирования. */
export const CLOUD_INTERVAL = "5 seconds";

/** Раз во сколько тиков фоновый цикл сверяется с Selectel (~1 мин, спека «Сбои и сверка»). */
export const RECONCILE_EVERY = 12;

/**
 * Сессии в очереди, которым облако должно найти место: ждут в очереди
 * (`waitingInQueue`), игру можно запустить (`placeableGame`), пользователь
 * не заблокирован, не свои игры (они раскатываются на свои серверы, а не
 * ставятся на облачные), без действующего резерва места
 * (`activeReservation` — место у сессии уже есть, игра для неё скачана или
 * качается) и стоят в очереди дольше двух проходов планировщика — значит,
 * он уже пробовал и места не нашёл.
 *
 * И только те, что облачный сервер класса `classId` сможет запустить
 * (итоговое ревью, Important 6), — иначе облако росло бы ради сессии,
 * которую новый сервер всё равно не возьмёт: класс должен быть среди
 * допустимых пользователю (`allowedClasses`), а если у игры есть строка
 * `game_requirements` и уже есть готовый облачный сервер с известным
 * железом — железо должно подходить (`fitsRequirements`). Железа ещё нет
 * (ни одного готового облачного сервера) или у игры нет требований —
 * сессия в счёт: судить не по чему (`cloudFitsGame`, `@cg/db`).
 * `classId = null` — не фильтруем (облако без класса сервер всё равно не
 * создаст, `missingConfig`).
 */
export const waitingDemand = (
  now: Date,
  classId: string | null,
): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const triedBefore = new Date(
      now.getTime() - 2 * Duration.toMillis(SCHEDULER_INTERVAL),
    );
    const candidates = yield* db
      .select({ userId: sessions.userId, appId: sessions.appId })
      .from(sessions)
      .where(
        and(
          waitingInQueue,
          placeableGame,
          not(userBlocked),
          not(activeReservation),
          lt(sessions.appId, OWN_APP_ID_MIN),
          lt(sessions.stateSince, triedBefore),
        ),
      );
    if (classId === null || candidates.length === 0) return candidates.length;

    const fits = new Map<string, boolean>();
    let n = 0;
    for (const session of candidates) {
      const key = `${session.userId}:${session.appId}`;
      let ok = fits.get(key);
      if (ok === undefined) {
        ok = yield* cloudFitsGame(session.userId, session.appId, classId);
        fits.set(key, ok);
      }
      if (ok) n += 1;
    }
    return n;
  }).pipe(Effect.orDie);

/**
 * Свободные места для Steam-сессий: подключённые серверы с ролью `worker`,
 * не на обслуживании, с классом и собранным шаблоном клиента Steam —
 * `slots − занятые − зарезервированные` (`activeReservation`: место за
 * сессией, для которой там качается игра). Облачные серверы, которые ещё
 * создаются или загружаются, не в счёт — `planScale` уже считает их местами
 * сам.
 */
export const freeSlots = (): Effect.Effect<number, never, Db | AgentHub> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const hub = yield* AgentHub;
    const connected = [...hub.connected()].filter(
      (id) => hub.info(id)?.roles.includes("worker") ?? false,
    );
    if (connected.length === 0) return 0;
    const candidates = yield* db
      .select({ id: workers.id, versions: workers.versions })
      .from(workers)
      .where(
        and(
          inArray(workers.id, connected),
          eq(workers.draining, false),
          isNotNull(workers.classId),
        ),
      );
    const pending = yield* db
      .select({ workerId: cloudServers.workerId })
      .from(cloudServers)
      .where(
        and(
          inArray(cloudServers.state, ["requested", "creating", "booting"]),
          isNotNull(cloudServers.workerId),
        ),
      );
    const pendingIds = new Set(pending.map((r) => r.workerId));
    const taken = yield* db
      .select({ workerId: sessions.workerId, n: count() })
      .from(sessions)
      .where(and(inArray(sessions.workerId, connected), holdsSlot))
      .groupBy(sessions.workerId);
    const reserved = yield* db
      .select({ workerId: sessions.reservedWorkerId, n: count() })
      .from(sessions)
      .where(
        and(inArray(sessions.reservedWorkerId, connected), activeReservation),
      )
      .groupBy(sessions.reservedWorkerId);
    const takenOf = new Map<string | null, number>();
    for (const r of [...taken, ...reserved])
      takenOf.set(r.workerId, (takenOf.get(r.workerId) ?? 0) + r.n);
    let free = 0;
    for (const worker of candidates) {
      if (!hasSteamClient(worker.versions) || pendingIds.has(worker.id))
        continue;
      const slots = hub.info(worker.id)?.slots ?? 0;
      free += Math.max(0, slots - (takenOf.get(worker.id) ?? 0));
    }
    return free;
  }).pipe(Effect.orDie);

/** Строки облачных серверов в состояниях `states`, старшие первыми. */
const rowsIn = (states: ReadonlyArray<CloudRow["state"]>) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(cloudServers)
      .where(inArray(cloudServers.state, [...states]))
      .orderBy(asc(cloudServers.createdAt), asc(cloudServers.id));
  }).pipe(Effect.orDie);

/** Сервер «на обслуживании» снова в работе: строка `ready`, воркер не `draining`. */
const backToReady = (row: CloudRow) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.transaction(() =>
      Effect.gen(function* () {
        yield* db
          .update(cloudServers)
          .set({ state: "ready", drainingAt: null })
          .where(eq(cloudServers.id, row.id));
        if (row.workerId !== null)
          yield* db
            .update(workers)
            .set({ draining: false })
            .where(eq(workers.id, row.workerId));
      }),
    );
  });

/**
 * K-in-N (итоговое ревью, Critical 1): если `FAILED_ROWS_LIMIT` заказанных
 * серверов провалились за последние `FAILED_ROWS_WINDOW_MIN` минут, создание
 * по спросу стоит, пока третья с конца ошибка не выйдет из окна. Нарастающая
 * пауза (`createBackoffMs`) сбрасывается первым же `ready`, и сервер, который
 * поднимается, но тут же пропадает (агент падает, образ сломан), иначе
 * заказывался бы снова и снова — каждый раз за оплаченный час. Считаются
 * строки с ошибкой и воркером (сервер заказывался); отказ «уже максимум» —
 * без воркера — не считается.
 */
const FAILED_ROWS_LIMIT = 3;
const FAILED_ROWS_WINDOW_MIN = 60;

/**
 * Довести одну строку на шаг (Task 4, тик п. 3). `requested` здесь не
 * обрабатывается — их создают отдельно, после остальных строк.
 */
const advance = (ctx: TickContext, row: CloudRow) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const hub = yield* AgentHub;
    const selectel = yield* Selectel;
    const { now, settings } = ctx;
    switch (row.state) {
      case "creating": {
        // Нет id сервера — процесс упал между заказом и записью: строку
        // доводит сверка (Task 5) по метке `cg-server`.
        if (row.osServerId === null) return;
        const osServerId = row.osServerId;
        const timeoutMs = settings.activeTimeoutMinutes * 60_000;
        const timedOut = now.getTime() - row.createdAt.getTime() > timeoutMs;
        // Асинхронные сбои создания — та же нарастающая пауза, что и сбой
        // при заказе (`failCreating`, итоговое ревью, Critical 1).
        const found = yield* selectel.getServer(osServerId);
        if (found._tag === "None")
          return yield* failCreating(
            ctx,
            row,
            "сервер пропал в Selectel до ACTIVE",
            "api",
          );
        const server = found.value;
        if (server.status === "ERROR")
          return yield* failCreating(
            ctx,
            row,
            `Selectel: ошибка создания сервера${server.fault === null ? "" : ` — ${server.fault}`}`,
            // «No valid host» — в зоне нет свободных GPU, как у синхронного
            // ответа Nova (`classify` в Selectel.ts).
            server.fault?.toLowerCase().includes("no valid host")
              ? "capacity"
              : "api",
          );
        if (server.status === "ACTIVE") {
          if (row.floatingIpId === null)
            return yield* failCreating(
              ctx,
              row,
              "у сервера нет плавающего IP",
              "api",
            );
          const fipId = row.floatingIpId;
          // Попытаться связать FIP и метить диски, даже если таймаут истёк (сервер может
          // быть медленный, но рабочий). Если шаг падёт и таймаут истёк, fail с его ошибкой.
          // Если шаг падёт но таймаут ещё не истёк, ошибка пройдёт через contained и retry.
          const step = Effect.gen(function* () {
            yield* selectel.associateFloatingIp(fipId, osServerId);
            for (const volumeId of server.volumeIds)
              yield* selectel.tagVolume(volumeId, {
                "cg-managed": ctx.tag,
                "cg-server": row.id,
              });
            yield* db
              .update(cloudServers)
              .set({
                state: "booting",
                activeAt: now,
                volumeId: server.volumeIds[0] ?? row.volumeId,
              })
              .where(eq(cloudServers.id, row.id));
          });
          yield* step.pipe(
            Effect.catch((error) => {
              // Фатальные ошибки Selectel (`auth`, `notConfigured`) должны пройти наружу,
              // чтобы `contained` их перехватил и конец тика + status.error
              if (error instanceof SelectelError && isFatal(error))
                return Effect.fail(error);
              // Остальные ошибки: если таймаут истёк, fail row; иначе retry
              if (timedOut)
                return error instanceof SelectelError
                  ? failCreating(ctx, row, error.message, error.kind)
                  : failCreating(ctx, row, String(error), "api");
              return Effect.fail(error);
            }),
          );
          return;
        }
        if (timedOut)
          return yield* failCreating(
            ctx,
            row,
            `сервер не стал ACTIVE за ${settings.activeTimeoutMinutes} мин (статус ${server.status})`,
            "api",
          );
        return;
      }
      case "booting": {
        const connected =
          row.workerId !== null && hub.connected().has(row.workerId);
        if (connected) {
          const [worker] = yield* db
            .select({ versions: workers.versions })
            .from(workers)
            .where(eq(workers.id, row.workerId!));
          if (hasSteamClient(worker?.versions ?? null)) {
            // Та же консоль, что собирала установку, — теперь и отметки
            // `consoleReadAt`/`consoleDoneAt` (Task 2): строки `cg-net …`
            // netProbe печатает уже после этого перехода, их дочитывает
            // `case "ready"` ниже по этим же меткам.
            let consoleReadAt: Date | null = null;
            let consoleDoneAt: Date | null = null;
            if (row.osServerId !== null) {
              consoleReadAt = now;
              if (yield* captureBootConsole(row.name, row.osServerId, now))
                consoleDoneAt = now;
            }
            yield* db
              .update(cloudServers)
              .set({ state: "ready", readyAt: now, consoleReadAt, consoleDoneAt })
              .where(eq(cloudServers.id, row.id));
            // Сервер поднялся — Selectel снова создаёт: пауза и счёт
            // ошибок подряд сбрасываются (Ruling E).
            ctx.status.createFailures = 0;
            ctx.status.pausedUntil = null;
            ctx.status.error = null;
            ctx.status.errorKind = null;
            const bootSeconds = Math.round(
              (now.getTime() - (row.activeAt ?? row.createdAt).getTime()) / 1000,
            );
            yield* Effect.logInfo("Cloud server ready", {
              name: row.name,
              workerId: row.workerId,
              bootSeconds,
            });
            return;
          }
        }
        const since = row.activeAt ?? row.createdAt;
        if (
          now.getTime() - since.getTime() >
          settings.enrollTimeoutMinutes * 60_000
        )
          yield* failCreating(
            ctx,
            row,
            connected
              ? `агент подключился, но шаблон клиента Steam не собран за ${settings.enrollTimeoutMinutes} мин`
              : `агент не подключился за ${settings.enrollTimeoutMinutes} мин после ACTIVE`,
            "api",
          );
        return;
      }
      case "ready": {
        if (row.workerId === null) return;
        if (hub.connected().has(row.workerId)) {
          // Строки `cg-net …` сетевой пробы (`netProbe`, `userData.ts`)
          // печатаются в консоль уже после того, как агент подключился и
          // сервер стал `ready`, — захват при переходе `booting → ready` их
          // не видит. Дочитываем консоль и здесь, пока не встретим маркер
          // `cg-net done`, не чаще раза в 30 с и не дольше 10 мин от
          // `readyAt` (Global Constraints) — дальше install.sh давно
          // закончился, а сервер всё равно не удаляем, пока на нём есть
          // работа.
          if (
            row.readyAt !== null &&
            row.consoleDoneAt === null &&
            row.osServerId !== null &&
            now.getTime() - row.readyAt.getTime() <= 10 * 60_000 &&
            (row.consoleReadAt === null ||
              now.getTime() - row.consoleReadAt.getTime() >= 30_000)
          ) {
            const osServerId = row.osServerId;
            const done = yield* captureBootConsole(row.name, osServerId, now);
            yield* db
              .update(cloudServers)
              .set({
                consoleReadAt: now,
                ...(done ? { consoleDoneAt: now } : {}),
              })
              .where(eq(cloudServers.id, row.id));
          }
          return;
        }
        // Агент готового сервера пропал (итоговое ревью, Important 2):
        // места он не даёт, а платим за него. Был на связи (подключение,
        // отчёт) недавно — ждём переподключения (рестарт агента, обрыв
        // сети); дольше ожидания агента — `failed` и пауза, как у сервера,
        // который не поднялся. После перезагрузки оркестратора (Important A)
        // метки не обновлены, но мы не считаем сервер упавшим до startedAt +
        // enrollTimeout — агент только переподключается.
        const [worker] = yield* db
          .select({ lastSeenAt: workers.lastSeenAt, statsAt: workers.statsAt })
          .from(workers)
          .where(eq(workers.id, row.workerId));
        const lastSeen = Math.max(
          (row.readyAt ?? row.createdAt).getTime(),
          worker?.lastSeenAt?.getTime() ?? 0,
          worker?.statsAt?.getTime() ?? 0,
          ctx.startedAt.getTime(),
        );
        if (now.getTime() - lastSeen > settings.enrollTimeoutMinutes * 60_000)
          yield* failCreating(
            ctx,
            row,
            `агент готового сервера не на связи дольше ${settings.enrollTimeoutMinutes} мин`,
            "api",
          );
        return;
      }
      case "draining": {
        // Повторная проверка через тик после пометки (Review Focus 2):
        // планировщик мог разместить сессию до того, как увидел пометку.
        if (row.workerId !== null && (yield* workerBusy(row.workerId))) {
          // Удалить просил админ — ждём, пока освободится; иначе сервер
          // снова нужен — возвращаем в работу.
          if (row.deleteRequestedAt !== null) return;
          yield* backToReady(row);
          return;
        }
        // Пока сервер был «на обслуживании», в очередь встали игроки, которых
        // он может взять, — не удаляем, возвращаем в работу (новый сервер
        // для них стоил бы ещё часа). Удалить просил админ — удаляем.
        if (
          row.deleteRequestedAt === null &&
          (yield* waitingDemand(now, settings.classId)) > 0
        ) {
          yield* backToReady(row);
          return;
        }
        yield* db
          .update(cloudServers)
          .set({ state: "deleting", deletingAt: now })
          .where(eq(cloudServers.id, row.id));
        yield* teardown(ctx, { ...row, state: "deleting", deletingAt: now });
        return;
      }
      case "failed":
      case "deleting":
        yield* teardown(ctx, row);
        return;
      default:
        return;
    }
  });

/**
 * Тик (Task 4): настройки и статус; инфраструктура (один раз); довести
 * каждую строку; решение `planScale`; создание; пометка «на обслуживании».
 * Ошибка Selectel `auth`/`notConfigured` — в статус и конец тика; прочие
 * ошибки одной строки не мешают остальным. Статус сохраняется в конце.
 * Облако выключено и строк нет — в Selectel не ходим вовсе.
 */
export const tick = (
  now: Date,
  startedAt: Date,
  memo: Set<string> = new Set(),
): Effect.Effect<void, never, Db | AgentHub | Selectel | OrchestratorConfig> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const hub = yield* AgentHub;
    const config = yield* OrchestratorConfig;
    const selectel = yield* Selectel;
    const settings = yield* loadCloudSettings;
    const stored = yield* loadCloudStatus;
    const pending = yield* rowsIn([...LIVE_CLOUD_STATES, "deleting", "failed"]);
    if (!settings.enabled && pending.length === 0) return;

    const paused =
      stored.pausedUntil !== null && new Date(stored.pausedUntil) > now;
    const ctx: TickContext = {
      now,
      startedAt,
      settings,
      tag: config.cloudInstallTag,
      publicUrl: config.publicUrl,
      status: {
        ...stored,
        checkedAt: now.toISOString(),
        // Ошибка прошлого тика держится, пока идёт пауза из-за неё; иначе
        // тик пишет её заново, если она повторится.
        error: paused ? stored.error : null,
        errorKind: paused ? stored.errorKind : null,
      },
      memo,
    };
    const { status } = ctx;

    const body = Effect.gen(function* () {
      // 1. Доступ к Selectel и срок токена.
      const expiresAt = yield* selectel.tokenExpiresAt();
      status.tokenExpiresAt = expiresAt === null ? null : expiresAt.toISOString();

      // 2. Однократная инфраструктура; без неё сервер не создать, но
      // удалять и доводить строки можно.
      if (status.infra === null) {
        yield* contained(
          ctx,
          "ensureInfra",
          "-",
          Effect.gen(function* () {
            status.infra = yield* selectel.ensureInfra(ctx.tag);
            status.floatingIpQuota = yield* selectel.floatingIpQuota();
          }),
        );
      }

      // 3. Довести строки.
      for (const row of pending)
        if (row.state !== "requested")
          yield* contained(ctx, row.state, row.id, advance(ctx, row));

      // K-in-N: много проваленных серверов за час — пауза создания.
      const recentFailed = yield* db
        .select({ createdAt: cloudServers.createdAt })
        .from(cloudServers)
        .where(
          and(
            inArray(cloudServers.state, ["failed", "deleted"]),
            isNotNull(cloudServers.error),
            isNotNull(cloudServers.workerId),
            gte(
              cloudServers.createdAt,
              new Date(now.getTime() - FAILED_ROWS_WINDOW_MIN * 60_000),
            ),
          ),
        )
        .orderBy(desc(cloudServers.createdAt))
        .limit(FAILED_ROWS_LIMIT)
        .pipe(Effect.orDie);
      if (recentFailed.length >= FAILED_ROWS_LIMIT) {
        const until = new Date(
          recentFailed[FAILED_ROWS_LIMIT - 1]!.createdAt.getTime() +
            FAILED_ROWS_WINDOW_MIN * 60_000,
        );
        if (status.pausedUntil === null || new Date(status.pausedUntil) < until)
          status.pausedUntil = until.toISOString();
        status.error = `Облако: ${FAILED_ROWS_LIMIT} сервера не поднялись за ${FAILED_ROWS_WINDOW_MIN} мин — создание приостановлено`;
      }

      const config = missingConfig(settings);
      const canCreate = () => {
        if (config !== null) {
          status.error = config;
          return false;
        }
        return status.infra !== null;
      };

      // Строки `requested` (админ: «Добавить сервер сейчас») — без
      // проверки спроса и паузы, но не сверх максимума. Админ успел
      // попросить удалить ещё не созданную строку — закрываем её, не
      // создавая.
      const requested = [];
      for (const row of pending.filter((r) => r.state === "requested")) {
        if (row.deleteRequestedAt === null) {
          requested.push(row);
          continue;
        }
        yield* db
          .update(cloudServers)
          .set({ state: "deleted", deletedAt: now })
          .where(
            and(
              eq(cloudServers.id, row.id),
              eq(cloudServers.state, "requested"),
            ),
          )
          .pipe(Effect.orDie);
      }
      if (requested.length > 0 && canCreate()) {
        let live = (yield* rowsIn(LIVE_CLOUD_STATES)).filter(
          (r) => r.state !== "requested",
        ).length;
        for (const row of requested) {
          if (live >= settings.maxServers) {
            yield* contained(
              ctx,
              "requested",
              row.id,
              failRow(
                row,
                `уже максимум облачных серверов (${settings.maxServers})`,
              ),
            );
            continue;
          }
          const ok = yield* createServer(ctx, row);
          if (!ok) break;
          live += 1;
        }
      }

      // 4. Решение по живым строкам после шага 3.
      const live = yield* rowsIn(LIVE_CLOUD_STATES);
      const connected = hub.connected();
      const servers = [];
      for (const row of live)
        servers.push({
          id: row.id,
          state: row.state,
          createdAt: row.createdAt,
          busy: row.workerId === null ? false : yield* workerBusy(row.workerId),
          deleteRequested: row.deleteRequestedAt !== null,
          // Во `freeSlots` готовый сервер входит, только пока агент на связи.
          contributesSlot:
            row.state === "ready" &&
            row.workerId !== null &&
            connected.has(row.workerId),
        });
      const waiting = yield* waitingDemand(now, settings.classId);
      const free = yield* freeSlots();
      const decision = planScale({
        settings,
        now,
        paused:
          status.pausedUntil !== null && new Date(status.pausedUntil) > now,
        waiting,
        freeSlots: free,
        servers,
      });

      // Решение скейлера в лог (2026-12-07: простой sel-dd65ee разбирали без
      // логов решения) — только когда он что-то делает, иначе цикл раз в 5 с
      // писал бы одну и ту же «ничего не делаю» строку постоянно. Ревью M4:
      // то же самое решение (те же create/drain и контекст) не пишется
      // повторно, пока оно не изменится — иначе цикл раз в 5 с писал бы
      // тысячи одинаковых строк, пока создание заблокировано шлюзом (ниже).
      // Дедуп — через тот же `ctx.memo`, что у I1 (сброс флагов выгрузки):
      // старый ключ решения убирается перед добавлением нового, так что в
      // памяти лежит не больше одного ключа `scaleDecision:` за раз.
      if (decision.create > 0 || decision.drain.length > 0) {
        const decisionKey = `scaleDecision:${JSON.stringify({
          create: decision.create,
          drain: decision.drain,
          waiting,
          freeSlots: free,
          live: live.length,
          spare: settings.enabled ? settings.spareSlots : 0,
          min: settings.enabled ? settings.minServers : 0,
          max: settings.maxServers,
        })}`;
        if (!ctx.memo.has(decisionKey)) {
          for (const key of ctx.memo)
            if (key.startsWith("scaleDecision:")) ctx.memo.delete(key);
          ctx.memo.add(decisionKey);
          yield* Effect.logInfo("Cloud scale decision", {
            create: decision.create,
            drain: decision.drain,
            waiting,
            freeSlots: free,
            live: live.length,
            spare: settings.enabled ? settings.spareSlots : 0,
            min: settings.enabled ? settings.minServers : 0,
            max: settings.maxServers,
          });
        }
      }

      // 5. Создание, по одному; первая ошибка Selectel — пауза и стоп.
      // То же правило, что у планировщика (`cloudCanCreate`).
      if (
        decision.create > 0 &&
        canCreate() &&
        cloudCanCreate(settings, status, selectel.configured, now)
      )
        for (let i = 0; i < decision.create; i++) {
          const ok = yield* createServer(ctx, undefined);
          if (!ok) break;
        }

      // 6. «На обслуживание»: удаление — только в следующем тике, после
      // повторной проверки занятости.
      for (const id of decision.drain) {
        const row = live.find((r) => r.id === id);
        if (row === undefined) continue;
        yield* contained(
          ctx,
          "drain",
          id,
          db.transaction(() =>
            Effect.gen(function* () {
              yield* db
                .update(cloudServers)
                .set({ state: "draining", drainingAt: now })
                .where(
                  and(
                    eq(cloudServers.id, id),
                    inArray(cloudServers.state, [...LIVE_CLOUD_STATES]),
                    ne(cloudServers.state, "draining"),
                  ),
                );
              if (row.workerId !== null)
                yield* db
                  .update(workers)
                  .set({ draining: true })
                  .where(eq(workers.id, row.workerId));
              // В логе — чтобы было видно, когда и почему сервер ушёл (2026-12-07:
              // простой sel-dd65ee разбирали без логов решения).
              yield* Effect.logInfo("Cloud server drained", {
                name: row.name,
                reason:
                  row.deleteRequestedAt !== null
                    ? "delete requested"
                    : "idle in delete window",
                enabled: settings.enabled,
              });
            }),
          ),
        );
      }
    });

    yield* body.pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          status.error = error.message;
          status.errorKind = error.kind;
          // Та же ошибка, что в прошлом тике (неверный пароль и т. п.), —
          // в статусе она уже есть, в лог не повторяем каждые 5 с.
          if (stored.error === error.message && stored.errorKind === error.kind)
            return;
          yield* Effect.logWarning("Cloud tick stopped: Selectel unavailable", {
            kind: error.kind,
            error: error.message,
          });
        }),
      ),
    );
    yield* saveCloudStatus(status);
  });

/**
 * Сверка (Task 5) — только если учётные данные Selectel заданы (итоговое
 * ревью, Important 3). Не по `enabled`: облако выключили при живых серверах
 * или сбой оставил объекты без строк — сироты всё равно должны найтись и
 * удалиться. Без учётных данных ходить в Selectel незачем — `reconcile` не
 * вызывается. Сама `reconcile` условия не проверяет — её работа именно в
 * том, чтобы находить объекты Selectel без строки в базе.
 */
export const reconcileIfNeeded = (
  now: Date,
  tag: string,
): Effect.Effect<void, never, Db | Selectel> =>
  Effect.gen(function* () {
    const selectel = yield* Selectel;
    if (!selectel.configured) return;
    yield* reconcile(now, tag);
  });

/** Фоновый цикл автомасштабирования (каждые 5 с); сбои прохода логируются. */
export const layer: Layer.Layer<
  never,
  never,
  Db | AgentHub | Selectel | OrchestratorConfig
> = Layer.effectDiscard(
  Effect.gen(function* () {
    // Момент запуска слоя — пол для отсчёта времени отсутствия агента (Important A):
    // после перезагрузки оркестратора метки последнего контакта агента не обновляются
    // до переподключения, но мы не падаем на здоровых серверах из-за долгого рестарта.
    const startedAt = yield* DateTime.nowAsDate;
    // «Консоль уже читали в этом тике» — живёт здесь же, одна на фоновый
    // фибер, не на тик: сбрасывать не нужно, строка консоли читается раз за
    // всё удаление (prepareDelete, cloudRows.ts).
    const memo = new Set<string>();
    // Счётчик живёт в этом фоновом фибере (не модуле), так что у каждого
    // построения слоя — свой отсчёт раз в RECONCILE_EVERY тиков.
    let ticksSinceReconcile = 0;
    const step = Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      yield* tick(now, startedAt, memo);
      ticksSinceReconcile += 1;
      if (ticksSinceReconcile < RECONCILE_EVERY) return;
      ticksSinceReconcile = 0;
      const config = yield* OrchestratorConfig;
      yield* reconcileIfNeeded(now, config.cloudInstallTag);
    });
    yield* step.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError("Cloud scaler tick failed", Cause.pretty(cause)),
      ),
      Effect.repeat(Schedule.spaced(CLOUD_INTERVAL)),
      Effect.forkScoped,
    );
  }),
);
