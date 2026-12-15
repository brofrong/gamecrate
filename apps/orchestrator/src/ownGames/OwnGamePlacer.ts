// Раскладка пакетов игр «Из ящика»: копия текущей версии на каждом месте, удаление копий
// старых версий и удалённых игр, затем уборка объектов бакета и строк.
import {
  type CurrentOwnPackage,
  currentOwnPackages,
  Db,
  deleteCopy,
  failQueuedSessionsOfGame,
  loadCloudSettings,
  type OwnCopyRow,
  ownCopies,
  requestCopySpace,
  SHARED_PLACE,
  sharedCloudWorkerIds,
} from "@cg/db";
import {
  type AgentReport,
  ownGameDeletedReason,
  type WorkerStats,
} from "@cg/rpc";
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
import * as OwnGameRepo from "./OwnGameRepo";
import { PackageLinks } from "./PackageLinks";
import { ownPlaces, type Place, sharedWriter } from "./places";

const PLACE_INTERVAL = "5 seconds";

export interface OwnGamePlacerShape {
  /** Обработать событие хаба в момент `now`. Сбои логируются. */
  readonly handle: (event: AgentHubEvent, now: Date) => Effect.Effect<void>;
  /** Проход: раскладка, удаление копий, уборка версий и удалённых игр. */
  readonly tick: (now: Date) => Effect.Effect<void>;
}

type Sent = { readonly workerId: string; readonly kind: "place" | "remove" };

type CopyRef = Pick<OwnCopyRow, "id" | "place" | "writerId">;

type OwnGameReport = Extract<
  AgentReport,
  {
    readonly _tag:
      | "OwnGamePlaced"
      | "OwnGamePlaceFailed"
      | "OwnGameRemoved"
      | "OwnGameRemoveFailed"
      | "OwnGameNeedsSpace";
  }
>;

const reports = (packages: WorkerStats["ownGames"], pkg: CurrentOwnPackage) =>
  (packages ?? []).some(
    (p) => p.slug === pkg.slug && p.version === pkg.version,
  );

const make = Effect.gen(function* () {
  const db = yield* Db;
  const hub = yield* AgentHub;
  const links = yield* PackageLinks;

  /**
   * Копия → агент и команда, ушедшая в его текущее соединение. (Пере)подключение или
   * отключение агента забывает его записи: команда могла потеряться, проход отправит снова.
   */
  const delivered = new Map<string, Sent>();
  /** Проход и отчёты по одному: проверка писателя и отправка — без зазора. */
  const lock = yield* Semaphore.make(1);

  const withDb = <A, E>(effect: Effect.Effect<A, E, Db>) =>
    Effect.provideService(effect, Db, db);

  const forget = (workerId: string) => {
    for (const [copyId, sent] of delivered)
      if (sent.workerId === workerId) delivered.delete(copyId);
  };

  const isDelivered = (
    copyId: string,
    workerId: string,
    kind: Sent["kind"],
  ) => {
    const sent = delivered.get(copyId);
    return sent?.workerId === workerId && sent.kind === kind;
  };

  /**
   * Кто ведёт копию. У своего места — сам сервер. У общей — записанный писатель, пока он на
   * связи: второй писатель в ту же папку сломал бы раскладку; после его отключения — новый.
   */
  const writerOf = (copy: CopyRef, sharedMode: ReadonlySet<string>) => {
    if (copy.place !== SHARED_PLACE) return copy.place;
    if (copy.writerId !== null && hub.connected().has(copy.writerId))
      return copy.writerId;
    return sharedWriter(hub, sharedMode);
  };

  const targetOf = (place: string) =>
    place === SHARED_PLACE ? ("shared" as const) : ("local" as const);

  const sendPlace = (
    pkg: CurrentOwnPackage,
    sha256: string,
    copy: CopyRef,
    sharedMode: ReadonlySet<string>,
  ) =>
    Effect.gen(function* () {
      const writer = writerOf(copy, sharedMode);
      if (
        writer === undefined ||
        !hub.connected().has(writer) ||
        isDelivered(copy.id, writer, "place")
      )
        return;
      const fields = {
        copyId: copy.id,
        workerId: writer,
        slug: pkg.slug,
        version: pkg.version,
        target: targetOf(copy.place),
      };
      const sent = yield* hub.send(writer, {
        _tag: "PlaceOwnGame",
        copyId: copy.id,
        slug: pkg.slug,
        version: pkg.version,
        url: links.presign(pkg.objectKey),
        sizeBytes: pkg.sizeBytes,
        sha256,
        format: pkg.format,
        command: pkg.command,
        target: fields.target,
      });
      if (!sent) {
        yield* Effect.logWarning(
          "PlaceOwnGame not delivered, will retry",
          fields,
        );
        return;
      }
      if (copy.writerId !== writer)
        yield* withDb(OwnGameRepo.assignWriter(copy.id, writer));
      delivered.set(copy.id, { workerId: writer, kind: "place" });
      yield* Effect.logInfo("PlaceOwnGame sent", fields);
    });

  /** Копия текущего пакета на месте `place`; `copy` — её строка, если есть. */
  const placeCopy = (
    pkg: CurrentOwnPackage,
    place: Place,
    copy: OwnCopyRow | undefined,
    stats: ReadonlyMap<string, WorkerStats | null>,
    sharedMode: ReadonlySet<string>,
  ) =>
    Effect.gen(function* () {
      const { sha256 } = pkg;
      if (sha256 === null) return;
      // Пакет уже лежит на сервере (разложен руками или отчёт потерялся) — качать нечего.
      if (
        place.target === "local" &&
        reports(stats.get(place.place)?.ownGames, pkg)
      ) {
        if (copy === undefined)
          yield* withDb(
            OwnGameRepo.insertCopy(pkg.versionId, place.place, "ready"),
          );
        else if (copy.state === "placing" || copy.state === "failed") {
          yield* withDb(
            OwnGameRepo.moveCopy(copy.id, ["placing", "failed"], "ready", null),
          );
          delivered.delete(copy.id);
        } else return;
        yield* Effect.logInfo("Own game copy already on the worker", {
          workerId: place.place,
          slug: pkg.slug,
          version: pkg.version,
        });
        return;
      }
      if (copy === undefined) {
        const id = yield* withDb(
          OwnGameRepo.insertCopy(pkg.versionId, place.place, "placing"),
        );
        if (id === undefined) return;
        return yield* sendPlace(
          pkg,
          sha256,
          { id, place: place.place, writerId: null },
          sharedMode,
        );
      }
      if (copy.state === "placing")
        yield* sendPlace(pkg, sha256, copy, sharedMode);
    });

  const sendRemove = (copy: OwnCopyRow, sharedMode: ReadonlySet<string>) =>
    Effect.gen(function* () {
      const writer = writerOf(copy, sharedMode);
      if (
        writer === undefined ||
        !hub.connected().has(writer) ||
        isDelivered(copy.id, writer, "remove")
      )
        return;
      const fields = {
        copyId: copy.id,
        workerId: writer,
        slug: copy.slug,
        version: copy.version,
        target: targetOf(copy.place),
      };
      const sent = yield* hub.send(writer, {
        _tag: "RemoveOwnGame",
        copyId: copy.id,
        slug: copy.slug,
        version: copy.version,
        target: fields.target,
      });
      if (!sent) {
        yield* Effect.logWarning(
          "RemoveOwnGame not delivered, will retry",
          fields,
        );
        return;
      }
      yield* withDb(
        OwnGameRepo.moveCopy(
          copy.id,
          ["placing", "ready", "removing"],
          "removing",
          writer,
        ),
      );
      delivered.set(copy.id, { workerId: writer, kind: "remove" });
      yield* Effect.logInfo("RemoveOwnGame sent", fields);
    });

  /** Копия версии, которая больше не нужна: старая версия или удалённая игра. */
  const retireCopy = (
    copy: OwnCopyRow,
    busy: (place: string, appId: number) => boolean,
    sharedMode: ReadonlySet<string>,
  ) =>
    Effect.gen(function* () {
      switch (copy.state) {
        case "failed":
          yield* withDb(deleteCopy(copy.id));
          delivered.delete(copy.id);
          return;
        case "placing":
          // Команда раскладки не уходила — на месте ничего нет.
          if (copy.writerId === null) {
            yield* withDb(deleteCopy(copy.id));
            delivered.delete(copy.id);
            return;
          }
          return yield* sendRemove(copy, sharedMode);
        case "ready":
          // Идущая сессия играет из этой папки.
          if (busy(copy.place, copy.appId)) return;
          return yield* sendRemove(copy, sharedMode);
        case "removing":
          return yield* sendRemove(copy, sharedMode);
      }
    });

  /**
   * Объекты и строки версий без копий, затем удалённые игры без версий и сессий. Сбой S3
   * держит только свою версию или игру: иначе очередь удалённой игры висела бы в `queued`.
   */
  const collect = (now: Date) =>
    Effect.gen(function* () {
      const versions = yield* withDb(OwnGameRepo.ownVersions());
      const left = new Set<number>();
      for (const version of versions) {
        const unused =
          !version.hasCopies &&
          (version.deleting ||
            (version.state === "ready" && version.version !== version.current));
        if (!unused) {
          left.add(version.appId);
          continue;
        }
        const fields = { appId: version.appId, version: version.version };
        yield* Effect.gen(function* () {
          // Объект раньше строки: без строки объект уже никто не найдёт.
          yield* links.deleteObject(version.objectKey);
          if (yield* withDb(OwnGameRepo.deleteVersion(version.id)))
            yield* Effect.logInfo("Own game version removed", fields);
          else left.add(version.appId);
        }).pipe(
          Effect.onError(() => Effect.sync(() => left.add(version.appId))),
          logFailure("Own game version cleanup failed", fields),
        );
      }
      for (const appId of yield* withDb(OwnGameRepo.deletingGames()))
        yield* Effect.gen(function* () {
          const failed = yield* withDb(
            failQueuedSessionsOfGame(appId, ownGameDeletedReason, now),
          );
          if (failed.length > 0)
            yield* Effect.logInfo(
              "Queued sessions of a deleted own game failed",
              { appId, sessionIds: failed },
            );
          if (left.has(appId) || (yield* withDb(OwnGameRepo.gameBusy(appId))))
            return;
          yield* links.deleteKeys(`images/${appId}/`);
          yield* links.deleteKeys(`packages/${appId}/`);
          if (yield* withDb(OwnGameRepo.deleteOwnGameRow(appId)))
            yield* Effect.logInfo("Own game removed", { appId });
        }).pipe(logFailure("Own game cleanup failed", { appId }));
    });

  const pass = (now: Date) =>
    Effect.gen(function* () {
      const workers = yield* withDb(OwnGameRepo.placeWorkers());
      const workerIds = new Set(workers.map((w) => w.id));
      const stats = new Map(workers.map((w) => [w.id, w.stats]));
      const settings = yield* withDb(loadCloudSettings);
      const sharedMode = yield* withDb(sharedCloudWorkerIds());
      const places = ownPlaces(workers, hub, {
        enabled: settings.sharedLibrary.enabled,
        sharedMode,
      });

      const copies: Array<OwnCopyRow> = [];
      for (const copy of yield* withDb(ownCopies())) {
        // Сервер удалили из админки: его копий больше нет вместе с ним.
        if (copy.place !== SHARED_PLACE && !workerIds.has(copy.place)) {
          yield* withDb(deleteCopy(copy.id));
          delivered.delete(copy.id);
          yield* Effect.logInfo("Own game copy of a removed worker dropped", {
            copyId: copy.id,
            place: copy.place,
          });
        } else copies.push(copy);
      }

      const packages = yield* withDb(currentOwnPackages());
      const current = new Set(packages.map((pkg) => pkg.versionId));
      const byKey = new Map(
        copies.map((copy) => [`${copy.versionId}|${copy.place}`, copy]),
      );
      for (const pkg of packages)
        for (const place of places)
          yield* placeCopy(
            pkg,
            place,
            byKey.get(`${pkg.versionId}|${place.place}`),
            stats,
            sharedMode,
          );

      const holders = yield* withDb(OwnGameRepo.slotHolders());
      const busy = (place: string, appId: number) =>
        holders.some(
          (h) =>
            h.appId === appId &&
            (place === SHARED_PLACE || h.workerId === place),
        );
      for (const copy of copies)
        if (!current.has(copy.versionId))
          yield* retireCopy(copy, busy, sharedMode);

      yield* collect(now).pipe(logFailure("Own games cleanup failed"));
    });

  const tick: OwnGamePlacerShape["tick"] = (now) =>
    links.configured
      ? lock
          .withPermit(pass(now))
          .pipe(logFailure("Own games placement tick failed"))
      : Effect.void;

  /** Отчёт считается только от того, кто ведёт копию: опоздавший прежний писатель — не итог. */
  const onReport = (workerId: string, report: OwnGameReport, now: Date) =>
    Effect.gen(function* () {
      const copy = yield* withDb(OwnGameRepo.copyById(report.copyId));
      const fields = { workerId, copyId: report.copyId };
      if (copy === undefined || copy.writerId !== workerId) {
        yield* Effect.logWarning(`Ignored ${report._tag}`, fields);
        return;
      }
      switch (report._tag) {
        case "OwnGamePlaced":
          if (
            yield* withDb(
              OwnGameRepo.moveCopy(copy.id, ["placing"], "ready", null),
            )
          )
            yield* Effect.logInfo("Own game copy placed", fields);
          delivered.delete(copy.id);
          return;
        case "OwnGamePlaceFailed":
          // Повтор — только по «Повторить» в админке: та же ошибка повторилась бы.
          if (
            yield* withDb(
              OwnGameRepo.moveCopy(
                copy.id,
                ["placing"],
                "failed",
                null,
                report.reason,
              ),
            )
          )
            yield* Effect.logWarning("Own game copy failed", {
              ...fields,
              reason: report.reason,
            });
          delivered.delete(copy.id);
          return;
        case "OwnGameRemoved":
          yield* withDb(deleteCopy(copy.id));
          delivered.delete(copy.id);
          yield* Effect.logInfo("Own game copy removed", fields);
          return;
        case "OwnGameRemoveFailed":
          // Запись о доставке остаётся: повтор — после переподключения агента, а не каждый проход.
          if (
            yield* withDb(
              OwnGameRepo.moveCopy(
                copy.id,
                ["removing"],
                "ready",
                null,
                report.reason,
              ),
            )
          )
            yield* Effect.logWarning("Own game copy removal failed", {
              ...fields,
              reason: report.reason,
            });
          return;
        case "OwnGameNeedsSpace": {
          if (yield* withDb(requestCopySpace(copy.id, report.sizeBytes, now))) {
            yield* Effect.logInfo("Own game copy space requested", {
              ...fields,
              sizeBytes: report.sizeBytes,
            });
            return;
          }
          // Разрешение потерялось при переподключении: агент спрашивает снова.
          if (copy.state === "placing" && copy.spaceGrantedAt !== null)
            yield* hub.send(workerId, {
              _tag: "GrantOwnGameSpace",
              copyId: copy.id,
            });
          return;
        }
      }
    });

  const handle: OwnGamePlacerShape["handle"] = (event, now) => {
    if (event._tag !== "Report")
      return lock.withPermit(Effect.sync(() => forget(event.workerId)));
    const { workerId, report } = event;
    switch (report._tag) {
      case "OwnGamePlaced":
      case "OwnGamePlaceFailed":
      case "OwnGameRemoved":
      case "OwnGameRemoveFailed":
      case "OwnGameNeedsSpace":
        return lock
          .withPermit(onReport(workerId, report, now))
          .pipe(logFailure("Own games report failed", { report: report._tag }));
      default:
        return Effect.void;
    }
  };

  return { handle, tick } satisfies OwnGamePlacerShape;
});

const startLoops = (placer: OwnGamePlacerShape) =>
  Effect.gen(function* () {
    const hub = yield* AgentHub;
    const events = yield* hub.subscribe;
    yield* PubSub.take(events).pipe(
      Effect.flatMap((event) =>
        DateTime.nowAsDate.pipe(
          Effect.flatMap((now) => placer.handle(event, now)),
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    );
    yield* DateTime.nowAsDate.pipe(
      Effect.flatMap(placer.tick),
      Effect.repeat(Schedule.spaced(PLACE_INTERVAL)),
      Effect.forkScoped,
    );
  });

export class OwnGamePlacer extends Context.Service<
  OwnGamePlacer,
  OwnGamePlacerShape
>()("@cg/orchestrator/OwnGamePlacer") {
  /** Сервис без фоновых циклов (тесты вызывают `handle`/`tick` сами). */
  static readonly layerWithoutLoops: Layer.Layer<
    OwnGamePlacer,
    never,
    Db | AgentHub | PackageLinks
  > = Layer.effect(OwnGamePlacer, make);

  static readonly layer: Layer.Layer<
    OwnGamePlacer,
    never,
    Db | AgentHub | PackageLinks
  > = Layer.effect(OwnGamePlacer, make.pipe(Effect.tap(startLoops)));
}
