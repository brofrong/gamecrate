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
  loadCloudSettings,
  loadCloudStatus,
  saveCloudStatus,
  sessions,
  workerBusy,
  workers,
} from "@cg/db";
import { type CloudSettings, OWN_APP_ID_MIN } from "@cg/rpc";
import {
  and,
  asc,
  count,
  eq,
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
import {
  type CloudRow,
  contained,
  createServer,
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
 */
export const waitingDemand = (
  now: Date,
): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const triedBefore = new Date(
      now.getTime() - 2 * Duration.toMillis(SCHEDULER_INTERVAL),
    );
    const [row] = yield* db
      .select({ n: count() })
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
    return row?.n ?? 0;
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

/** Чего не хватает в настройках для создания сервера; всё есть — `null`. */
const missingConfig = (settings: CloudSettings): string | null => {
  const missing = [
    settings.imageId.trim() === "" ? "образ диска" : null,
    settings.classId === null ? "класс" : null,
    settings.regionId === null ? "регион" : null,
  ].filter((m) => m !== null);
  return missing.length === 0
    ? null
    : `Облако: не задан ${missing.join(" / ")} облачных серверов`;
};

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
        const found = yield* selectel.getServer(osServerId);
        if (found._tag === "None")
          return yield* failRow(row, "сервер пропал в Selectel до ACTIVE");
        const server = found.value;
        if (server.status === "ERROR")
          return yield* failRow(
            row,
            `Selectel: ошибка создания сервера${server.fault === null ? "" : ` — ${server.fault}`}`,
          );
        if (server.status === "ACTIVE") {
          if (row.floatingIpId === null)
            return yield* failRow(row, "у сервера нет плавающего IP");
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
                return failRow(
                  row,
                  error instanceof SelectelError
                    ? error.message
                    : String(error),
                );
              return Effect.fail(error);
            }),
          );
          return;
        }
        if (timedOut)
          return yield* failRow(
            row,
            `сервер не стал ACTIVE за ${settings.activeTimeoutMinutes} мин (статус ${server.status})`,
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
            yield* db
              .update(cloudServers)
              .set({ state: "ready", readyAt: now })
              .where(eq(cloudServers.id, row.id));
            // Сервер поднялся — Selectel снова создаёт: пауза и счёт
            // ошибок подряд сбрасываются (Ruling E).
            ctx.status.createFailures = 0;
            ctx.status.pausedUntil = null;
            ctx.status.error = null;
            return;
          }
        }
        const since = row.activeAt ?? row.createdAt;
        if (
          now.getTime() - since.getTime() >
          settings.enrollTimeoutMinutes * 60_000
        )
          yield* failRow(
            row,
            connected
              ? `агент подключился, но шаблон клиента Steam не собран за ${settings.enrollTimeoutMinutes} мин`
              : `агент не подключился за ${settings.enrollTimeoutMinutes} мин после ACTIVE`,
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
          yield* db.transaction(() =>
            Effect.gen(function* () {
              yield* db
                .update(cloudServers)
                .set({ state: "ready", drainingAt: null })
                .where(eq(cloudServers.id, row.id));
              yield* db
                .update(workers)
                .set({ draining: false })
                .where(eq(workers.id, row.workerId!));
            }),
          );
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
): Effect.Effect<void, never, Db | AgentHub | Selectel | OrchestratorConfig> =>
  Effect.gen(function* () {
    const db = yield* Db;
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
      settings,
      tag: config.cloudInstallTag,
      publicUrl: config.publicUrl,
      status: {
        ...stored,
        checkedAt: now.toISOString(),
        // Ошибка прошлого тика держится, пока идёт пауза из-за неё; иначе
        // тик пишет её заново, если она повторится.
        error: paused ? stored.error : null,
      },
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

      const config = missingConfig(settings);
      const canCreate = () => {
        if (config !== null) {
          status.error = config;
          return false;
        }
        return status.infra !== null;
      };

      // Строки `requested` (админ: «Добавить сервер сейчас») — без
      // проверки спроса и паузы, но не сверх максимума.
      const requested = pending.filter((r) => r.state === "requested");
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
      const servers = [];
      for (const row of live)
        servers.push({
          id: row.id,
          state: row.state,
          createdAt: row.createdAt,
          busy: row.workerId === null ? false : yield* workerBusy(row.workerId),
          deleteRequested: row.deleteRequestedAt !== null,
        });
      const decision = planScale({
        settings,
        now,
        paused:
          status.pausedUntil !== null && new Date(status.pausedUntil) > now,
        waiting: yield* waitingDemand(now),
        freeSlots: yield* freeSlots(),
        servers,
      });

      // 5. Создание, по одному; первая ошибка Selectel — пауза и стоп.
      if (decision.create > 0 && canCreate())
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
            }),
          ),
        );
      }
    });

    yield* body.pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          status.error = error.message;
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
 * Сверка (Task 5) — только если есть, что сверять: то же условие, что у
 * обычного тика выше (round 1 finding 3). Облако выключено и ни одной
 * «небезразличной» строки нет — сама `reconcile` не вызывается вовсе,
 * иначе установка без Selectel (или с выключенным облаком) ходила бы туда
 * каждую минуту понапрасну. `reconcile` сама по себе условия не проверяет —
 * её работа именно в том, чтобы находить объекты Selectel без строки в базе.
 */
export const reconcileIfNeeded = (
  now: Date,
  tag: string,
): Effect.Effect<void, never, Db | Selectel> =>
  Effect.gen(function* () {
    const settings = yield* loadCloudSettings;
    const pending = yield* rowsIn([...LIVE_CLOUD_STATES, "deleting", "failed"]);
    if (!settings.enabled && pending.length === 0) return;
    yield* reconcile(now, tag);
  });

/** Фоновый цикл автомасштабирования (каждые 5 с); сбои прохода логируются. */
export const layer: Layer.Layer<
  never,
  never,
  Db | AgentHub | Selectel | OrchestratorConfig
> = Layer.effectDiscard(
  Effect.gen(function* () {
    // Счётчик живёт в этом фоновом фибере (не модуле), так что у каждого
    // построения слоя — свой отсчёт раз в RECONCILE_EVERY тиков.
    let ticksSinceReconcile = 0;
    const step = Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      yield* tick(now);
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
