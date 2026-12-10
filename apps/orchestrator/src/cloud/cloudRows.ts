// Шаги одной строки облачного сервера для цикла `CloudScaler` (Task 4 плана
// «Автомасштабирование»): создание в Selectel, перевод в `failed`, удаление
// сервера → диска → IP и снятие воркера с эксплуатации. Вынесено из
// `CloudScaler.ts`, чтобы тот держал только порядок тика и решение.
import {
  cloudServers,
  Db,
  enrollCloudWorker,
  retireWorker,
  workerBusy,
  workers,
} from "@cg/db";
import type { CloudProviderStatus, CloudSettings } from "@cg/rpc";
import { and, eq } from "drizzle-orm";
import { Effect, Option } from "effect";
import { randomBytes } from "node:crypto";
import { AgentHub } from "../agents/AgentHub";
import { captureBootConsole } from "./bootConsole";
import { Selectel, SelectelError } from "./Selectel";
import { userData } from "./userData";

/** Пул (зона доступности) облачных серверов в регионе `ru-6` (Global Constraints). */
export const CLOUD_ZONE = "ru-6a";

/** Строка таблицы облачных серверов. */
export type CloudRow = typeof cloudServers.$inferSelect;

/** Статус облака, который тик собирает по ходу и сохраняет в конце. */
export type MutableStatus = {
  -readonly [K in keyof CloudProviderStatus]: CloudProviderStatus[K];
};

/** Общее для шагов тика: момент, настройки, метка установки, статус. */
export interface TickContext {
  readonly now: Date;
  readonly startedAt: Date;
  readonly settings: CloudSettings;
  readonly tag: string;
  readonly publicUrl: string;
  readonly status: MutableStatus;
  /**
   * Что уже сделано в этом тике по строке — переживает тик (живёт в
   * `CloudScaler.layer` рядом со `startedAt`), чтобы не повторять за каждый
   * тик: `console:<rowId>` — консоль уже прочитана перед удалением (Nova
   * может удалять сервер несколько тиков подряд), `postponed:<rowId>` —
   * предупреждение «delete postponed» уже написано для этой строки.
   */
  readonly memo: Set<string>;
}

/** Ошибки, после которых в Selectel идти бесполезно: нет учётных данных или доступа. */
export const isFatal = (error: SelectelError): boolean =>
  error.kind === "auth" || error.kind === "notConfigured";

const isSelectelError = (error: unknown): error is SelectelError =>
  error instanceof SelectelError;

/**
 * Шаг одной строки: ошибка Selectel `auth`/`notConfigured` идёт наружу и
 * завершает тик, любая другая ошибка или дефект — в лог и в `status.error`,
 * строка повторится в следующем тике, остальные строки обрабатываются дальше.
 */
export const contained = <E, R>(
  ctx: TickContext,
  what: string,
  rowId: string,
  step: Effect.Effect<unknown, E, R>,
): Effect.Effect<void, SelectelError, R> =>
  step.pipe(
    Effect.asVoid,
    Effect.catch((error: E) => {
      if (isSelectelError(error) && isFatal(error)) return Effect.fail(error);
      const message = isSelectelError(error) ? error.message : String(error);
      ctx.status.error = message;
      ctx.status.errorKind = isSelectelError(error) ? error.kind : null;
      return Effect.logWarning("Cloud server step failed", {
        what,
        rowId,
        error: message,
      });
    }),
    Effect.catchDefect((defect) =>
      Effect.gen(function* () {
        ctx.status.error = `Облако: сбой шага «${what}»`;
        ctx.status.errorKind = null;
        yield* Effect.logError("Cloud server step crashed", {
          what,
          rowId,
          defect: String(defect),
        });
      }),
    ),
  );

/**
 * Пауза создания после `failures`-й ошибки подряд (Ruling E): 30 с × 2^(n−1),
 * не больше 10 минут.
 */
export const createBackoffMs = (failures: number): number =>
  Math.min(30_000 * 2 ** Math.max(0, failures - 1), 600_000);

/**
 * Строка → `failed` с причиной. Воркер (если уже заведён) сразу помечается
 * `draining`, чтобы планировщик не разместил на нём сессию, пока строка
 * ждёт удаления (удаляется она только в следующем тике). Одной транзакцией.
 */
export const failRow = (
  row: Pick<CloudRow, "id" | "workerId" | "name" | "state">,
  reason: string,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.transaction(() =>
      Effect.gen(function* () {
        yield* db
          .update(cloudServers)
          .set({ state: "failed", error: reason })
          .where(eq(cloudServers.id, row.id));
        if (row.workerId !== null)
          yield* db
            .update(workers)
            .set({ draining: true })
            .where(eq(workers.id, row.workerId));
      }),
    );
    yield* Effect.logWarning("Cloud server failed", {
      name: row.name,
      reason,
      state: row.state,
    });
  }).pipe(Effect.orDie);

/** Вид ошибки Selectel (`SelectelError.kind`) — пишется в `status.errorKind`. */
export type SelectelErrorKind = SelectelError["kind"];

/**
 * Провал создания сервера — нарастающая пауза (Ruling E; итоговое ревью,
 * Critical 1): счёт ошибок подряд +1, `pausedUntil = now +
 * createBackoffMs(n)`, ошибка и её вид — в статус. Одинаково для сбоя при
 * заказе (`createServer`) и для асинхронных: сервер пропал, `ERROR`, нет
 * IP, не стал ACTIVE, агент не подключился или пропал. Сбрасывает счёт
 * только переход какого-нибудь сервера в `ready`.
 */
export const recordCreateFailure = (
  ctx: TickContext,
  rowId: string,
  kind: SelectelErrorKind,
  message: string,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { now, status } = ctx;
    const failures = status.createFailures + 1;
    status.createFailures = failures;
    status.pausedUntil = new Date(
      now.getTime() + createBackoffMs(failures),
    ).toISOString();
    status.error = message;
    status.errorKind = kind;
    yield* Effect.logWarning("Cloud server create failed, pausing", {
      rowId,
      kind,
      error: message,
      failures,
      pausedUntil: status.pausedUntil,
    });
  });

/** `failRow` + `recordCreateFailure`: сервер не поднялся — строка `failed` и пауза. */
export const failCreating = (
  ctx: TickContext,
  row: Pick<CloudRow, "id" | "workerId" | "name" | "state">,
  reason: string,
  kind: SelectelErrorKind,
): Effect.Effect<void, never, Db> =>
  Effect.andThen(
    failRow(row, reason),
    recordCreateFailure(ctx, row.id, kind, reason),
  );

/**
 * Перед первым шагом удаления (спека §«Загрузка облачного сервера»): дать
 * агенту (если он есть) дослать уже накопленные логи — `AgentHub.requestLogFlush`
 * сам решает, ждать ли ("wait") или можно продолжать ("go": нет соединения,
 * нет этой возможности у агента, таймаут дождались); запрашивается только
 * один раз на строку (`memo` с ключом `flushed:<rowId>`) — иначе после
 * `deleteServer` Nova удаляет сервер асинхронно, и следующий тик видит
 * тот же сервер и тот же hub-коннекшен ещё живым (Bun закрывает мёртвый
 * socket только по ping/idle-таймауту), и просит повторный флаш, который
 * ждёт все 30 с `LOG_FLUSH_TIMEOUT` и пишет ложное «Log flush timed out»
 * (итоговое ревью, Important I1). Затем, один раз на строку (`console:<rowId>`,
 * переживает только текущий запуск оркестратора — после перезапуска строка,
 * которую Nova ещё удаляет, прочитается заново, это не вредит,
 * `insertBootLines` дедуплицирует), прочитать консоль — последний шанс
 * увидеть, что происходило на сервере, если агент так и не подключился или
 * подключился, но не успел ничего отправить. `false` — подождать ещё: тик
 * не блокируется, следующая попытка — через `CLOUD_INTERVAL`.
 */
export const prepareDelete = (
  ctx: TickContext,
  row: CloudRow,
): Effect.Effect<boolean, never, Db | Selectel | AgentHub> =>
  Effect.gen(function* () {
    if (row.workerId !== null) {
      const flushedKey = `flushed:${row.id}`;
      if (!ctx.memo.has(flushedKey)) {
        const hub = yield* AgentHub;
        if ((yield* hub.requestLogFlush(row.workerId, ctx.now)) === "wait")
          return false;
        ctx.memo.add(flushedKey);
      }
    }
    const key = `console:${row.id}`;
    if (!ctx.memo.has(key) && row.osServerId !== null) {
      yield* captureBootConsole(row.name, row.osServerId, ctx.now);
      ctx.memo.add(key);
    }
    return true;
  });

/**
 * Удаление строки `failed`/`deleting` (спека «Удаление»), по шагу за тик,
 * если Selectel не успел: занят работой — ждём (сервер с сессией не удаляется
 * никогда); сервер в Selectel есть — записать id его диска (у сервера,
 * упавшего до ACTIVE, диск ещё без метки и не в строке — без этого он
 * потерялся бы при рестарте), запросить удаление и, если сервер ещё есть,
 * ждать следующего тика; сервера нет — диски, плавающий IP,
 * `retireWorker` и `deleted`. Удаления в Selectel идемпотентны (404 — успех),
 * так что повтор после частичного сбоя безопасен.
 */
export const teardown = (ctx: TickContext, row: CloudRow) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const selectel = yield* Selectel;
    const { now } = ctx;
    if (row.workerId !== null && (yield* workerBusy(row.workerId))) {
      const postponedKey = `postponed:${row.id}`;
      if (!ctx.memo.has(postponedKey)) {
        ctx.memo.add(postponedKey);
        yield* Effect.logWarning("Cloud server has work, delete postponed", {
          rowId: row.id,
          workerId: row.workerId,
        });
      }
      return;
    }
    if (row.deletingAt === null)
      yield* db
        .update(cloudServers)
        .set({ deletingAt: now })
        .where(eq(cloudServers.id, row.id));

    if (!(yield* prepareDelete(ctx, row))) return;

    const volumeIds = new Set<string>();
    if (row.volumeId !== null) volumeIds.add(row.volumeId);
    if (row.osServerId !== null) {
      const found = yield* selectel.getServer(row.osServerId);
      if (Option.isSome(found)) {
        for (const id of found.value.volumeIds) volumeIds.add(id);
        const first = found.value.volumeIds[0];
        if (row.volumeId === null && first !== undefined)
          yield* db
            .update(cloudServers)
            .set({ volumeId: first })
            .where(eq(cloudServers.id, row.id));
        yield* selectel.deleteServer(row.osServerId);
        // Nova удаляет асинхронно: диск отцепится, только когда сервера
        // не станет, — до тех пор ждём.
        if (Option.isSome(yield* selectel.getServer(row.osServerId))) return;
      }
    }
    for (const id of volumeIds) yield* selectel.deleteVolume(id);
    if (row.floatingIpId !== null)
      yield* selectel.deleteFloatingIp(row.floatingIpId);
    if (row.workerId !== null) yield* retireWorker(row.workerId, now);
    yield* db
      .update(cloudServers)
      .set({ state: "deleted", deletedAt: now })
      .where(eq(cloudServers.id, row.id));
    yield* Effect.logInfo("Cloud server deleted", {
      rowId: row.id,
      name: row.name,
    });
  });

/**
 * Создать один облачный сервер (Task 4, тик п. 5): новую строку или строку
 * `requested` от админки (`existing`). Воркер и одноразовый код
 * (`enrollCloudWorker`, TTL = ожидание ACTIVE + ожидание агента) и строка
 * `creating` — одной транзакцией; затем плавающий IP и сервер с user_data
 * (`install.sh` с этим кодом и IP) и метаданными `cg-managed`/`cg-server`,
 * id записываются в строку по мере появления. Ошибка Selectel — строка
 * `failed`, счёт ошибок подряд и пауза (`createBackoffMs`), `false` (в этом
 * тике больше не создаём); `auth`/`notConfigured` — наружу. Ошибки БД — в
 * лог, `false`. Нужны `status.infra` и образ/класс/регион в настройках —
 * их проверяет вызывающий.
 */
export const createServer = (
  ctx: TickContext,
  existing: CloudRow | undefined,
): Effect.Effect<boolean, SelectelError, Db | Selectel> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const selectel = yield* Selectel;
    const { now, settings, status } = ctx;
    const infra = status.infra!;
    const id = existing?.id ?? crypto.randomUUID();
    const name = existing?.name ?? `sel-${randomBytes(3).toString("hex")}`;
    const workerId = name;
    const codeTtlMs =
      (settings.enrollTimeoutMinutes + settings.activeTimeoutMinutes) * 60_000;

    // createdAt — момент заказа сервера (от него считается таймаут ACTIVE),
    // а не момент, когда админ поставил строку `requested`.
    const code = yield* db
      .transaction(() =>
        Effect.gen(function* () {
          const code = yield* enrollCloudWorker(workerId, {
            classId: settings.classId!,
            regionId: settings.regionId!,
            codeTtlMs,
          });
          const values = {
            state: "creating" as const,
            workerId,
            imageId: settings.imageId,
            flavorId: settings.flavorId,
            createdAt: now,
          };
          if (existing === undefined)
            yield* db.insert(cloudServers).values({ id, name, ...values });
          else
            yield* db
              .update(cloudServers)
              .set(values)
              .where(
                and(
                  eq(cloudServers.id, id),
                  eq(cloudServers.state, "requested"),
                ),
              );
          return code;
        }),
      )
      .pipe(Effect.orDie);

    const order = Effect.gen(function* () {
      const fip = yield* selectel.createFloatingIp(
        infra.externalNetworkId,
        ctx.tag,
      );
      yield* db
        .update(cloudServers)
        .set({ floatingIpId: fip.id, publicIp: fip.address })
        .where(eq(cloudServers.id, id))
        .pipe(Effect.orDie);
      const server = yield* selectel.createServer({
        name,
        flavorId: settings.flavorId,
        imageId: settings.imageId,
        volumeGb: settings.volumeGb,
        volumeType: settings.volumeType,
        zone: CLOUD_ZONE,
        networkId: infra.networkId,
        securityGroupId: infra.securityGroupId,
        userData: userData({
          publicUrl: ctx.publicUrl,
          code,
          publicIp: fip.address,
        }),
        metadata: { "cg-managed": ctx.tag, "cg-server": id },
      });
      yield* db
        .update(cloudServers)
        .set({ osServerId: server.id })
        .where(eq(cloudServers.id, id))
        .pipe(Effect.orDie);
      yield* Effect.logInfo("Cloud server ordered", {
        rowId: id,
        name,
        osServerId: server.id,
      });
    });

    return yield* order.pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* failRow(
            { id, workerId, name, state: "creating" },
            error.message,
          );
          if (isFatal(error)) return yield* Effect.fail(error);
          yield* recordCreateFailure(ctx, id, error.kind, error.message);
          return false;
        }),
      ),
    );
  }).pipe(
    Effect.catchDefect((defect) =>
      Effect.gen(function* () {
        ctx.status.error = "Облако: сбой создания сервера";
        ctx.status.errorKind = null;
        yield* Effect.logError("Cloud server create crashed", String(defect));
        return false;
      }),
    ),
  );
