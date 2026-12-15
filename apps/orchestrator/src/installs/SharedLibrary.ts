// Общая библиотека игр облачных серверов: место под копии (разрешение или вытеснение версий),
// удаление версий агентом хранилища и сверка файлов хранилища с базой.
import {
  Db,
  evictionCandidates,
  grantCopySpace,
  grantedCopyCount,
} from "@cg/db";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  PubSub,
  Schedule,
  Semaphore,
} from "effect";
import { AgentHub, type AgentHubEvent } from "../agents/AgentHub";
import { logFailure } from "../logFailure";
import { DISPATCH_INTERVAL } from "./InstallDispatcher";
import * as SharedLibraryRepo from "./SharedLibraryRepo";
import { planSpace } from "./sharedSpace";

/**
 * Замер места агент шлёт раз в 5 с, и он может быть снят до `rm -rf`. Столько после удаления
 * версии считаем, что место ещё освобождается: по старому замеру вытеснили бы лишнее.
 */
export const SPACE_SETTLE_MS = 15_000;

/** Ключ запроса места: id задачи и копии из разных таблиц не должны совпасть. */
const requestKey = (request: SharedLibraryRepo.SpaceRequest) =>
  "jobId" in request ? `job:${request.jobId}` : `copy:${request.copyId}`;

export interface SharedLibraryShape {
  /** Обработать событие хаба в момент `now`. Сбои логируются. */
  readonly handle: (event: AgentHubEvent, now: Date) => Effect.Effect<void>;
  /** Проход: место ждущим задачам, затем DeleteSharedVersion по удаляемым версиям. */
  readonly tick: (now: Date) => Effect.Effect<void>;
}

const make = Effect.gen(function* () {
  const db = yield* Db;
  const hub = yield* AgentHub;

  /**
   * Версия → агент, в текущее соединение которого ушёл её DeleteSharedVersion. Его
   * (пере)подключение или отключение забывает их: команда могла потеряться, проход отправит
   * её снова (повтор безвреден — папки уже нет).
   */
  const delivered = new Map<string, string>();
  /** До этого момента (мс) место после удаления версии ещё не видно в замере. */
  let settleUntil = 0;
  /** Запросы (`requestKey`), о переполнении которых уже предупредили. */
  const reportedFull = new Set<string>();
  /**
   * Агент, который сверяет хранилище. Пока сверка идёт, копирование не разрешаем: свежая
   * версия без строки в списке `keep*` ушла бы в мусор.
   */
  let sweeping: string | undefined;
  /** Проход и обработка событий по одному: проверка «сверки нет» и разрешение — без зазора. */
  const lock = yield* Semaphore.make(1);

  const withDb = <A, E>(effect: Effect.Effect<A, E, Db>) =>
    Effect.provideService(effect, Db, db);

  const isReady = (workerId: string) =>
    hub.info(workerId)?.sharedLibrary === "ready";

  const forget = (workerId: string) => {
    for (const [versionId, target] of delivered)
      if (target === workerId) delivered.delete(versionId);
    if (sweeping === workerId) sweeping = undefined;
  };

  const publish = (workerId: string, jobId: string) =>
    Effect.gen(function* () {
      if (!isReady(workerId)) return;
      const sent = yield* hub.send(workerId, { _tag: "PublishInstall", jobId });
      if (sent)
        yield* Effect.logInfo("PublishInstall sent", { workerId, jobId });
    });

  /**
   * Переподключение: разрешения его задач — снова (агент повтор игнорирует), и сверка, если
   * ни одна задача хранилища и ни одна разрешённая копия пакета не идут: иначе подготовка
   * задачи (`staging/<jobId>`) — в мусор, а место копии, ещё не видное в списках, — под удар.
   */
  const connected = (workerId: string) =>
    Effect.gen(function* () {
      if (!isReady(workerId)) return;
      for (const job of yield* withDb(
        SharedLibraryRepo.grantedRunning(workerId),
      ))
        yield* publish(workerId, job.jobId);
      if (sweeping !== undefined) return;
      if ((yield* withDb(SharedLibraryRepo.runningSharedJobs())) > 0) return;
      if ((yield* withDb(grantedCopyCount())) > 0) return;
      const known = yield* withDb(SharedLibraryRepo.knownPaths());
      const sent = yield* hub.send(workerId, {
        _tag: "SweepSharedLibrary",
        keepVersions: known.versions,
        keepRuntimes: known.runtimes,
        keepStaging: known.staging,
      });
      if (!sent) return;
      sweeping = workerId;
      yield* Effect.logInfo("SweepSharedLibrary sent", { workerId });
    });

  const handle: SharedLibraryShape["handle"] = (event, now) => {
    const effect = Effect.suspend(() => {
      if (event._tag === "Disconnected")
        return Effect.sync(() => forget(event.workerId));
      if (event._tag === "Connected") {
        forget(event.workerId);
        return connected(event.workerId);
      }
      const { workerId, report } = event;
      switch (report._tag) {
        case "InstallNeedsSpace":
          return withDb(
            SharedLibraryRepo.requestSpace(
              workerId,
              report.jobId,
              report.sizeBytes,
            ),
          ).pipe(
            Effect.flatMap((recorded) =>
              recorded
                ? Effect.logInfo("Shared library space requested", {
                    workerId,
                    jobId: report.jobId,
                    sizeBytes: report.sizeBytes,
                  })
                : Effect.logWarning("Ignored InstallNeedsSpace", {
                    workerId,
                    jobId: report.jobId,
                  }),
            ),
          );
        case "SharedLibrarySwept":
          return Effect.gen(function* () {
            if (sweeping === workerId) sweeping = undefined;
            const dropped = yield* withDb(
              SharedLibraryRepo.dropMissing(report.missing),
            );
            yield* Effect.logInfo("Shared library swept", {
              workerId,
              dropped,
            });
          });
        case "SharedVersionDeleted":
          return Effect.gen(function* () {
            delivered.delete(report.versionId);
            const removed = yield* withDb(
              SharedLibraryRepo.removeVersion(report.versionId),
            );
            const fields = { workerId, versionId: report.versionId };
            if (removed) settleUntil = now.getTime() + SPACE_SETTLE_MS;
            yield* removed
              ? Effect.logInfo("Shared version deleted", fields)
              : Effect.logWarning(
                  "Ignored SharedVersionDeleted for a version not being deleted",
                  fields,
                );
          });
        case "SharedVersionDeleteFailed":
          return Effect.gen(function* () {
            delivered.delete(report.versionId);
            yield* withDb(
              SharedLibraryRepo.clearDeleting(report.versionId, report.reason),
            );
            yield* Effect.logWarning("Shared version delete failed", {
              workerId,
              versionId: report.versionId,
              reason: report.reason,
            });
          });
        default:
          return Effect.void;
      }
    });
    return lock.withPermit(effect).pipe(
      logFailure("Shared library event handling failed", {
        workerId: event.workerId,
        event: event._tag === "Report" ? event.report._tag : event._tag,
      }),
    );
  };

  /**
   * Разрешение записать и отправить: задаче — PublishInstall, копии пакета — GrantOwnGameSpace
   * только её писателю. `false` — разрешение уже не нужно (итог, отмена, смена писателя).
   */
  const grantRequest = (request: SharedLibraryRepo.SpaceRequest, now: Date) =>
    Effect.gen(function* () {
      const { workerId, sizeBytes } = request;
      if ("jobId" in request) {
        const { jobId } = request;
        if (!(yield* withDb(SharedLibraryRepo.grant(jobId, now)))) return false;
        yield* Effect.logInfo("Shared library space granted", {
          workerId,
          jobId,
          sizeBytes,
        });
        yield* publish(workerId, jobId);
        return true;
      }
      const { copyId } = request;
      if (!(yield* withDb(grantCopySpace(copyId, now, workerId)))) return false;
      yield* Effect.logInfo("Shared library space granted", {
        workerId,
        copyId,
        sizeBytes,
      });
      yield* hub.send(workerId, { _tag: "GrantOwnGameSpace", copyId });
      return true;
    });

  /**
   * Задачи и копии пакетов по порядку получают место из одного снимка: разрешённые копии
   * сразу учитываются в `inFlight`, вытесненные версии — в числе удаляемых. Вытеснение
   * удалось не целиком (версию заняли под блокировкой) — в этом проходе больше не разрешаем:
   * план считался с ней, следующий проход посчитает заново.
   */
  const grantSpace = (now: Date) =>
    Effect.gen(function* () {
      const pending = yield* withDb(SharedLibraryRepo.pendingSpace());
      const waiting = new Set(pending.map(requestKey));
      for (const jobId of reportedFull)
        if (!waiting.has(jobId)) reportedFull.delete(jobId);
      if (pending.length === 0) return;
      const space = yield* withDb(SharedLibraryRepo.librarySpace(now));
      let inFlight = yield* withDb(SharedLibraryRepo.inFlightBytes());
      // Недавнее удаление считаем ещё идущим: свободное место в замере пока прежнее.
      const settling = now.getTime() < settleUntil;
      let deletingCount =
        (yield* withDb(SharedLibraryRepo.deletingVersions())).length +
        (settling ? 1 : 0);
      let candidates = yield* withDb(evictionCandidates());
      const failing = yield* withDb(SharedLibraryRepo.failingVersionIds());
      candidates = candidates.filter((c) => !failing.has(c.id));
      for (const request of pending) {
        const { sizeBytes } = request;
        const key = requestKey(request);
        const subject =
          "jobId" in request
            ? { jobId: request.jobId }
            : { copyId: request.copyId };
        const plan = planSpace({
          freeBytes: space.freeBytes,
          inFlightBytes: inFlight,
          needBytes: sizeBytes,
          deletingCount,
          candidates,
        });
        switch (plan._tag) {
          case "Grant": {
            if (!(yield* grantRequest(request, now))) break;
            inFlight += sizeBytes;
            reportedFull.delete(key);
            break;
          }
          case "Evict": {
            const marked = new Set(
              yield* withDb(
                SharedLibraryRepo.markDeleting(
                  plan.versions.map((v) => v.id),
                  now,
                ),
              ),
            );
            for (const version of plan.versions) {
              if (!marked.has(version.id)) continue;
              yield* Effect.logWarning("Shared library eviction", {
                appId: version.appId,
                buildId: version.buildId,
                sizeBytes: version.sizeBytes,
                lastLaunchAt: version.lastLaunchAt,
                deficitBytes: plan.deficitBytes,
                ...subject,
              });
            }
            if (marked.size < plan.versions.length) return;
            deletingCount += marked.size;
            candidates = candidates.filter((c) => !marked.has(c.id));
            break;
          }
          case "Wait": {
            if (plan.reason !== "full" || reportedFull.has(key)) break;
            reportedFull.add(key);
            yield* Effect.logWarning("Shared library full: all versions busy", {
              ...subject,
              needBytes: sizeBytes,
            });
            break;
          }
        }
      }
    });

  /**
   * DeleteSharedVersion — первому подключённому агенту с готовым хранилищем: хранилище одно
   * на все серверы. Не доставлено — остальные ждут следующего прохода.
   */
  const deliverDeletes = Effect.gen(function* () {
    const versions = yield* withDb(SharedLibraryRepo.deletingVersions());
    // Пометку сняли или строку удалили иначе — забываем.
    const pending = new Set(versions.map((v) => v.id));
    for (const versionId of delivered.keys())
      if (!pending.has(versionId)) delivered.delete(versionId);
    const target = [...hub.connected()].find(isReady);
    if (target === undefined) return;
    for (const version of versions) {
      if (delivered.has(version.id)) continue;
      const fields = {
        workerId: target,
        versionId: version.id,
        path: version.path,
      };
      const sent = yield* hub.send(target, {
        _tag: "DeleteSharedVersion",
        versionId: version.id,
        path: version.path,
      });
      if (!sent) {
        yield* Effect.logWarning(
          "DeleteSharedVersion not delivered, will retry",
          fields,
        );
        return;
      }
      delivered.set(version.id, target);
      yield* Effect.logInfo("DeleteSharedVersion sent", fields);
    }
  });

  const tick: SharedLibraryShape["tick"] = (now) =>
    lock
      .withPermit(
        Effect.gen(function* () {
          if (sweeping === undefined)
            yield* grantSpace(now).pipe(
              logFailure("Shared library space planning failed"),
            );
          yield* deliverDeletes;
        }),
      )
      .pipe(logFailure("Shared library tick failed"));

  return { handle, tick } satisfies SharedLibraryShape;
});

/** Подписка на хаб и проход раз в `DISPATCH_INTERVAL` (как у InstallDispatcher). */
const startLoops = (library: SharedLibraryShape) =>
  Effect.gen(function* () {
    const hub = yield* AgentHub;
    const events = yield* hub.subscribe;
    yield* PubSub.take(events).pipe(
      Effect.flatMap((event) =>
        DateTime.nowAsDate.pipe(
          Effect.flatMap((now) => library.handle(event, now)),
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    );
    yield* DateTime.nowAsDate.pipe(
      Effect.flatMap(library.tick),
      Effect.repeat(Schedule.spaced(DISPATCH_INTERVAL)),
      Effect.forkScoped,
    );
  });

export class SharedLibrary extends Context.Service<
  SharedLibrary,
  SharedLibraryShape
>()("@cg/orchestrator/SharedLibrary") {
  /** Сервис без фоновых циклов (тесты вызывают `handle`/`tick` сами). */
  static readonly layerWithoutLoops: Layer.Layer<
    SharedLibrary,
    never,
    Db | AgentHub
  > = Layer.effect(SharedLibrary, make);

  static readonly layer: Layer.Layer<SharedLibrary, never, Db | AgentHub> =
    Layer.effect(SharedLibrary, make.pipe(Effect.tap(startLoops)));
}
