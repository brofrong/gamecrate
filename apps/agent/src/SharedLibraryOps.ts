// Команды оркестратора по общей библиотеке: удаление версии и сверка хранилища с
// его базой. Всё на хранилище — через `ShareCommand`: NFS `hard` подвесил бы
// синхронный вызов вместе со всем агентом.
import { dirname, join } from "node:path";
import type { AgentReport } from "@cg/rpc";
import { Cause, Context, Effect, Layer, Option, Queue } from "effect";
import { AgentConfig } from "./config";
import { isValidId } from "./ids";
import {
  SHARED_MARKER,
  ShareCommand,
  type ShareError,
  sharedPath,
} from "./SharedLibrary";

/** Что оставить в хранилище: пути версий и рантаймов, id задач в `staging/`. */
export interface SharedKeep {
  readonly keepVersions: ReadonlyArray<string>;
  readonly keepRuntimes: ReadonlyArray<string>;
  readonly keepStaging: ReadonlyArray<string>;
}

export interface SharedLibraryOpsShape {
  /** Удаляет в фоне; итог — `SharedVersionDeleted`/`SharedVersionDeleteFailed`. */
  readonly deleteVersion: (
    versionId: string,
    path: string,
  ) => Effect.Effect<void>;
  /** Кончается ответом `SharedLibrarySwept`; прерванная сверка не отвечает. */
  readonly sweep: (keep: SharedKeep) => Effect.Effect<void>;
  readonly reports: Queue.Queue<AgentReport>;
}

/** Версия — ровно `games/<appId>/<build>`: путь глубже или мельче снёс бы чужое. */
// Версия может быть с точками (EGS версии типа 1.0.2), но не . или ..
const VERSION_PATH = /^games\/[A-Za-z0-9._+-]+\/[A-Za-z0-9._+-]+$/;

const SWEPT_KINDS = ["games", "runtimes"] as const;

const make = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const share = yield* ShareCommand;
  const scope = yield* Effect.scope;
  const reports = yield* Queue.unbounded<AgentReport>();
  const emit = (report: AgentReport) => Queue.offer(reports, report);
  /**
   * Оркестратор повторяет недоставленную команду после переподключения: второе
   * удаление той же версии не запускаем, итог первого отвечает и на повтор.
   */
  const pendingDeletes = new Set<string>();

  const isValidVersionPath = (relative: string) => {
    const parts = relative.split("/");
    return (
      VERSION_PATH.test(relative) &&
      parts.length === 3 &&
      parts.every((p) => p !== "." && p !== "..")
    );
  };

  const resolve = (relative: string) => {
    try {
      return sharedPath(config, relative);
    } catch {
      return undefined;
    }
  };

  /** Без маркера в каталоге не хранилище, а пустая точка монтирования. */
  const mounted = (root: string) =>
    share
      .exists(join(root, SHARED_MARKER))
      .pipe(Effect.orElseSucceed(() => false));

  const removeVersion = (
    root: string,
    versionId: string,
    target: string,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const failed = (reason: string) =>
        emit({ _tag: "SharedVersionDeleteFailed", versionId, reason });
      if (!(yield* mounted(root)))
        return yield* failed("shared library is not mounted");
      const trashed = join(root, "trash", versionId);
      const moveError = yield* Effect.gen(function* () {
        if (!(yield* share.exists(target))) return;
        yield* share.run(["mkdir", "-p", "--", join(root, "trash")]);
        yield* share.run(["rm", "-rf", "--", trashed]);
        // `rename` убирает версию из `games/` сразу; долгая очистка — уже в корзине.
        yield* share.run(["mv", "-T", target, trashed]);
      }).pipe(
        Effect.as(undefined),
        Effect.catch((error: ShareError) => Effect.succeed(error)),
      );
      if (moveError !== undefined) {
        // Папку могла увести в корзину параллельная сверка: её нет — значит, удалена.
        const left = yield* share
          .exists(target)
          .pipe(Effect.orElseSucceed(() => true));
        if (left) {
          yield* Effect.logWarning("Shared version delete failed", {
            versionId,
            error: moveError.message,
          });
          return yield* failed(moveError.message);
        }
      }
      // Сбой очистки корзины — не `Failed`: по нему оркестратор снова выдавал бы
      // сессиям версию, которой в `games/` уже нет. Корзину доберёт сверка.
      yield* share.run(["rm", "-rf", "--", trashed]).pipe(
        Effect.catch((error: ShareError) =>
          Effect.logWarning("Emptying the shared trash failed", {
            versionId,
            error: error.message,
          }),
        ),
      );
      yield* Effect.logInfo("Shared version deleted", { versionId });
      yield* emit({ _tag: "SharedVersionDeleted", versionId });
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logError("Shared version delete crashed", {
              versionId,
              cause: Cause.pretty(cause),
            }).pipe(
              Effect.andThen(
                emit({
                  _tag: "SharedVersionDeleteFailed",
                  versionId,
                  reason: "internal error",
                }),
              ),
            ),
      ),
    );

  const deleteVersion = (versionId: string, path: string) =>
    Effect.gen(function* () {
      if (Option.isNone(config.sharedLibraryDir))
        return yield* Effect.logWarning(
          "DeleteSharedVersion without SHARED_LIBRARY_DIR",
          { versionId, path },
        );
      const root = config.sharedLibraryDir.value;
      const target = isValidVersionPath(path) ? resolve(path) : undefined;
      if (!isValidId(versionId) || target === undefined) {
        yield* Effect.logError("Rejected invalid DeleteSharedVersion", {
          versionId,
          path,
        });
        return yield* emit({
          _tag: "SharedVersionDeleteFailed",
          versionId,
          reason: `invalid shared version: ${JSON.stringify(path)}`,
        });
      }
      if (pendingDeletes.has(versionId))
        return yield* Effect.logInfo(
          "DeleteSharedVersion dropped: already removing",
          { versionId },
        );
      pendingDeletes.add(versionId);
      yield* Effect.logInfo("DeleteSharedVersion accepted", { versionId });
      yield* Effect.forkIn(
        removeVersion(root, versionId, target).pipe(
          Effect.ensuring(
            Effect.sync(() => void pendingDeletes.delete(versionId)),
          ),
        ),
        scope,
      );
    });

  /** Сбой одной записи сверки не останавливает остальные. */
  const step = <A>(
    what: string,
    effect: Effect.Effect<A, ShareError>,
    fallback: A,
  ) =>
    effect.pipe(
      Effect.catch((error: ShareError) =>
        Effect.logWarning("Shared library sweep step failed", {
          what,
          error: error.message,
        }).pipe(Effect.as(fallback)),
      ),
    );

  /**
   * Переносит неизвестные версии/рантаймы и dead staging-папки в корзину и вычисляет
   * `missing`. Не удаляет содержимое `trash/` — это долгая операция делается отдельно.
   */
  const moveToTrash = (root: string, keep: SharedKeep) =>
    Effect.gen(function* () {
      // Пустая точка монтирования: «нет ничего» вычеркнуло бы из базы все версии.
      if (!(yield* mounted(root))) {
        yield* Effect.logWarning("Shared library sweep skipped: not mounted");
        return { missing: [], batch: undefined };
      }
      const missing: Array<string> = [];
      for (const relative of [...keep.keepVersions, ...keep.keepRuntimes]) {
        const path = resolve(relative);
        if (path === undefined) {
          yield* Effect.logWarning("Sweep keeps an invalid path", { relative });
          continue;
        }
        // Ошибка проверки — не «нет»: зависший NFS не должен стирать версии из базы.
        const present = yield* step(
          `stat ${relative}`,
          share.exists(path),
          true,
        );
        if (!present) missing.push(relative);
      }

      const kept = new Set([...keep.keepVersions, ...keep.keepRuntimes]);
      const batch = join(root, "trash", `sweep-${crypto.randomUUID()}`);
      for (const kind of SWEPT_KINDS) {
        for (const app of yield* step(
          `list ${kind}`,
          share.list(join(root, kind)),
          [],
        ))
          for (const build of yield* step(
            `list ${kind}/${app}`,
            share.list(join(root, kind, app)),
            [],
          )) {
            const relative = `${kind}/${app}/${build}`;
            if (kept.has(relative)) continue;
            const destination = join(batch, relative);
            yield* step(
              `move ${relative}`,
              share
                .run(["mkdir", "-p", "--", dirname(destination)])
                .pipe(
                  Effect.andThen(
                    share.run(["mv", "-T", join(root, relative), destination]),
                  ),
                ),
              undefined,
            );
          }
      }

      const staging = new Set(keep.keepStaging);
      for (const job of yield* step(
        "list staging",
        share.list(join(root, "staging")),
        [],
      ))
        if (!staging.has(job))
          yield* step(
            `move staging/${job} to trash`,
            share.run([
              "mv",
              "-T",
              join(root, "staging", job),
              join(batch, `staging-${job}`),
            ]),
            undefined,
          );
      return { missing, batch, root };
    });

  /** Удаляет всё содержимое `trash/`, включая только что перенесённое в batch. */
  const emptyTrash = (batch: string | undefined, root?: string) =>
    Effect.gen(function* () {
      if (batch === undefined || root === undefined) return;
      for (const entry of yield* step(
        "list trash",
        share.list(join(root, "trash")),
        [],
      ))
        yield* step(
          `remove trash/${entry}`,
          share.run(["rm", "-rf", "--", join(root, "trash", entry)]),
          undefined,
        );
    });

  const sweep = (keep: SharedKeep) =>
    Effect.gen(function* () {
      const { missing, batch, root } = yield* Option.match(
        config.sharedLibraryDir,
        {
          onNone: () =>
            Effect.logWarning(
              "SweepSharedLibrary without SHARED_LIBRARY_DIR",
            ).pipe(
              Effect.as({ missing: [], batch: undefined, root: undefined }),
            ),
          onSome: (root) =>
            moveToTrash(root, keep).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                  ? Effect.interrupt
                  : Effect.logError("Shared library sweep crashed", {
                      cause: Cause.pretty(cause),
                    }).pipe(
                      Effect.as({
                        missing: [],
                        batch: undefined,
                        root: undefined,
                      }),
                    ),
              ),
            ),
        },
      );
      // Ответ перед удалением файлов из корзины: оркестратор сразу начинает выдавать версии.
      yield* emit({ _tag: "SharedLibrarySwept", missing });
      // Очистка корзины синхронно, в этом же fiber в скоупе соединения (прерывается при обрыве канала).
      yield* emptyTrash(batch, root);
    });

  return { deleteVersion, sweep, reports } satisfies SharedLibraryOpsShape;
});

export class SharedLibraryOps extends Context.Service<
  SharedLibraryOps,
  SharedLibraryOpsShape
>()("@cg/agent/SharedLibraryOps") {
  static readonly layer = Layer.effect(SharedLibraryOps, make);
}
