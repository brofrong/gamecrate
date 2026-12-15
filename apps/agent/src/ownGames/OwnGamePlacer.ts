// Раскладка пакетов «Из ящика»: скачать архив в scratch, распаковать рядом с
// местом и одним `mv -T` появиться как `<slug>/<version>` с исполняемым `run`.
// Всё на месте раскладки — через `ShareCommand`: общая библиотека — NFS `hard`,
// синхронный вызов подвесил бы весь агент.
import { readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  type AgentCommand,
  type AgentReport,
  OwnGameSlug,
  OwnGameVersion,
} from "@cg/rpc";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Schema,
  Semaphore,
} from "effect";
import { AgentConfig } from "../config";
import { FreeSpace } from "../DiskSpace";
import { isValidId } from "../ids";
import { SHARED_MARKER, ShareCommand } from "../SharedLibrary";
import { PlaceError, runScript, unpackArgv, unpackedBytes } from "./archive";
import { downloadVerified } from "./download";

export type PlaceOwnGame = Extract<AgentCommand, { _tag: "PlaceOwnGame" }>;
export type RemoveOwnGame = Extract<AgentCommand, { _tag: "RemoveOwnGame" }>;

export interface OwnGamePlacerShape {
  /** Раскладывает в фоне; итог — `OwnGamePlaced`/`OwnGamePlaceFailed`. */
  readonly place: (command: PlaceOwnGame) => Effect.Effect<void>;
  readonly grant: (copyId: string) => Effect.Effect<void>;
  /** Удаляет в фоне; итог — `OwnGameRemoved`/`OwnGameRemoveFailed`. */
  readonly remove: (command: RemoveOwnGame) => Effect.Effect<void>;
  /** Прерывает все раскладки с target: "shared" (разрыв связи с оркестратором). */
  readonly interruptShared: () => Effect.Effect<void>;
  readonly reports: Queue.Queue<AgentReport>;
}

interface Job {
  readonly grant: Deferred.Deferred<void>;
  readonly target: "local" | "shared";
  /** Своя у каждой попытки: `.staging/<copyId>-<nonce>`, попытки не делят stage. */
  readonly nonce: string;
  /** Распакованный размер, пока раскладка ждёт место в общей библиотеке. */
  needsSpace: number | undefined;
  fiber: Fiber.Fiber<unknown> | undefined;
}

/** Где лежит копия и её временные каталоги — на той же ФС, что и цель. */
interface Spot {
  readonly target: string;
  readonly stage: string;
  readonly trash: string;
}

/** Своё имя: `.build-*` — недособранное `add-game.sh`, его не трогаем. */
const LOCAL_PREFIX = ".place-";
const SCRATCH_PREFIX = ".own-";

const GiB = 1024 ** 3;
/** Дольше не ждём: на зависшем NFS очистка прерванной раскладки не кончится никогда. */
const INTERRUPT_TIMEOUT_MS = 30000;

const NOT_MOUNTED = "Общая библиотека не подключена";
const NO_RUN = "В пакете нет файла запуска run";

const fail = (reason: string) => Effect.fail(new PlaceError({ reason }));

const isSlug = Schema.is(OwnGameSlug);
const isVersion = Schema.is(OwnGameVersion);

const make = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const share = yield* ShareCommand;
  const freeSpace = yield* FreeSpace;
  const scope = yield* Effect.scope;
  const reports = yield* Queue.unbounded<AgentReport>();
  const emit = (report: AgentReport) => Queue.offer(reports, report);
  /**
   * Оркестратор повторяет недоставленную команду после переподключения: вторую
   * раскладку той же копии не запускаем, итог первой отвечает и на повтор.
   */
  const jobs = new Map<string, Job>();
  const removing = new Set<string>();
  /** Одна загрузка и одна распаковка за раз: scratch и диск не делятся на всех. */
  const downloadLock = yield* Semaphore.make(1);
  const unpackLock = yield* Semaphore.make(1);

  /** Остатки раскладки, прерванной перезапуском: в именах только наш префикс. */
  const clearLeftovers = (dir: string, prefix: string) =>
    Effect.tryPromise(() => readdir(dir)).pipe(
      Effect.orElseSucceed((): Array<string> => []),
      Effect.flatMap((names) =>
        Effect.forEach(
          names.filter((name) => name.startsWith(prefix)),
          (name) =>
            Effect.tryPromise(() =>
              rm(join(dir, name), { recursive: true, force: true }),
            ).pipe(
              Effect.catch((error) =>
                Effect.logWarning("Removing own game leftovers failed", {
                  path: join(dir, name),
                  error: String(error),
                }),
              ),
            ),
          { discard: true },
        ),
      ),
    );
  if (Option.isSome(config.gamesDir))
    yield* clearLeftovers(config.gamesDir.value, LOCAL_PREFIX);
  yield* clearLeftovers(config.scratchDir, SCRATCH_PREFIX);

  const check = (argv: ReadonlyArray<string>) =>
    share.run(argv).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  const isFile = (path: string) => check(["test", "-f", path]);
  const isExecutable = (path: string) =>
    Effect.all([isFile(path), check(["test", "-x", path])]).pipe(
      Effect.map(([file, executable]) => file && executable),
    );
  const placed = (target: string) => isExecutable(join(target, "run"));
  /** Сбой проверки (ESTALE, EIO) — не «пакета нет»: иначе удаление отчиталось бы успехом. */
  const checkExists = (path: string) =>
    share
      .exists(path)
      .pipe(
        Effect.catchTag("ShareError", (error) =>
          fail(`Не удалось удалить пакет: ${error.message}`),
        ),
      );

  /**
   * Stages копии в общей библиотеке, кроме `keep`: у каждой попытки свой нонс, и прерванная
   * попытка или упавшая раскладка иначе оставит свой stage на NFS навсегда.
   */
  const clearStages = (stageDir: string, copyId: string, keep?: string) =>
    Effect.gen(function* () {
      const names = yield* share
        .list(stageDir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      yield* Effect.forEach(
        names.filter(
          (name) =>
            (name === copyId || name.startsWith(`${copyId}-`)) && name !== keep,
        ),
        (name) =>
          share.run(["rm", "-rf", "--", join(stageDir, name)]).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Removing own game shared stage failed", {
                copyId,
                stage: name,
                error: error.message,
              }),
            ),
          ),
        { discard: true },
      );
    });

  /** Без маркера в каталоге не хранилище, а пустая точка монтирования. */
  const requireMounted = (root: string) =>
    share.exists(join(root, SHARED_MARKER)).pipe(
      Effect.orElseSucceed(() => false),
      Effect.flatMap((ready) => (ready ? Effect.void : fail(NOT_MOUNTED))),
    );

  const locate = (command: PlaceOwnGame | RemoveOwnGame, nonce?: string) =>
    Effect.gen(function* () {
      const { copyId, slug, version } = command;
      if (!isSlug(slug) || !isVersion(version))
        return yield* fail("Недопустимое имя пакета");
      if (command.target === "local") {
        if (Option.isNone(config.gamesDir))
          return yield* fail("На сервере нет GAMES_DIR");
        const root = config.gamesDir.value;
        return {
          target: join(root, slug, version),
          stage: join(root, `${LOCAL_PREFIX}${copyId}`),
          trash: join(root, `${LOCAL_PREFIX}trash-${copyId}`),
        } satisfies Spot;
      }
      if (Option.isNone(config.sharedLibraryDir))
        return yield* fail(NOT_MOUNTED);
      yield* requireMounted(config.sharedLibraryDir.value);
      const root = join(config.sharedLibraryDir.value, "own-games");
      const stageName = nonce ? `${copyId}-${nonce}` : copyId;
      return {
        target: join(root, slug, version),
        stage: join(root, ".staging", stageName),
        trash: join(root, ".staging", `trash-${stageName}`),
      } satisfies Spot;
    });

  /** Измерить не удалось — не мешаем: проверку повторит сама запись. */
  const requireSpace = (dir: string, bytes: number) =>
    freeSpace(dir).pipe(
      Effect.flatMap((free) => {
        const need = bytes + config.minFreeGb * GiB;
        return free >= need
          ? Effect.void
          : fail(`Мало места: нужно ${Math.ceil(need / GiB)} ГБ`);
      }),
      Effect.catchTag("DiskSpaceError", (error) =>
        Effect.logWarning("Measuring free disk space failed", {
          dir: error.dir,
          error: error.message,
        }),
      ),
    );

  const step = (argv: ReadonlyArray<string>, reason: string) =>
    share.run(argv).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Own game step failed", {
          command: argv[0],
          error: error.message,
        }).pipe(Effect.andThen(fail(reason))),
      ),
    );

  const removeLocal = (path: string) =>
    Effect.tryPromise(() => rm(path, { force: true })).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Removing own game scratch file failed", {
          path,
          error: String(error),
        }),
      ),
    );

  /** Корень пакета — единственная папка верхнего уровня, если она одна. */
  const packageRoot = (unpacked: string) =>
    Effect.gen(function* () {
      const names = (yield* share
        .list(unpacked)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).filter(
        // Служебная папка архиватора macOS: с ней «одна папка» стала бы двумя.
        (name) => name !== "__MACOSX",
      );
      const only = names.length === 1 ? join(unpacked, names[0]!) : undefined;
      return only !== undefined &&
        (yield* check(["test", "-d", only])) &&
        !(yield* check(["test", "-L", only]))
        ? only
        : unpacked;
    });

  const writeRun = (command: PlaceOwnGame, root: string, runFile: string) =>
    Effect.gen(function* () {
      const launch = command.command.trim();
      const run = join(root, "run");
      if (launch === "") {
        if (!(yield* isExecutable(run))) return yield* fail(NO_RUN);
        return;
      }
      const path = launch.split(/\s+/)[0]!;
      const file = join(root, path);
      if (!(yield* isFile(file)))
        return yield* fail(`Нет файла запуска ${path}`);
      // zip из Windows теряет бит исполнения; по симлинку chmod ушёл бы за пакет.
      if (!(yield* check(["test", "-L", file])))
        yield* step(["chmod", "a+x", file], "Не удалось разложить пакет");
      yield* Effect.tryPromise({
        try: () => writeFile(runFile, runScript(launch), { mode: 0o755 }),
        catch: () => new PlaceError({ reason: "Не удалось записать run" }),
      });
      // Симлинк `run` в пакете увёл бы `cp` за его пределы.
      yield* step(["rm", "-f", "--", run], "Не удалось записать run");
      yield* step(["cp", "--", runFile, run], "Не удалось записать run");
      yield* step(["chmod", "755", run], "Не удалось записать run");
    });

  const unpackAndMove = (
    command: PlaceOwnGame,
    spot: Spot,
    archive: string,
    runFile: string,
  ) =>
    Effect.gen(function* () {
      const unpacked = join(spot.stage, "x");
      yield* step(
        ["rm", "-rf", "--", spot.stage],
        "Не удалось разложить пакет",
      );
      yield* step(
        ["mkdir", "-p", "--", unpacked],
        "Не удалось разложить пакет",
      );
      yield* step(
        unpackArgv(command.format, archive, unpacked),
        "Не удалось распаковать пакет",
      );
      const root = yield* packageRoot(unpacked);
      yield* writeRun(command, root, runFile);
      yield* step(
        ["mkdir", "-p", "--", dirname(spot.target)],
        "Не удалось разложить пакет",
      );
      // Цель могли занять прошлый запуск, сосед по общей библиотеке или прерванная
      // попытка этой копии: готовый `run` в цели — та же копия, раскладка удалась.
      const moved = yield* check(["mv", "-T", root, spot.target]);
      if (moved || (yield* placed(spot.target))) return;
      return yield* fail(
        (yield* check(["test", "-e", spot.target]))
          ? `Каталог ${command.slug}/${command.version} уже есть без run`
          : "Не удалось разложить пакет",
      );
    });

  const placeCopy = (command: PlaceOwnGame, job: Job) =>
    Effect.gen(function* () {
      const { copyId } = command;
      const spot = yield* locate(command, job.nonce);
      if (yield* placed(spot.target))
        return yield* Effect.logInfo("Own game already in place", { copyId });
      if (command.target === "shared")
        yield* clearStages(dirname(spot.stage), copyId, basename(spot.stage));
      const archive = join(
        config.scratchDir,
        `${SCRATCH_PREFIX}${copyId}.archive`,
      );
      const runFile = join(config.scratchDir, `${SCRATCH_PREFIX}${copyId}.run`);
      const cleanup = Effect.all(
        [
          removeLocal(archive),
          removeLocal(runFile),
          share.run(["rm", "-rf", "--", spot.stage]).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Removing own game stage failed", {
                copyId,
                error: error.message,
              }),
            ),
          ),
        ],
        { discard: true },
      );
      yield* Effect.gen(function* () {
        const unpacked = yield* Effect.gen(function* () {
          yield* requireSpace(config.scratchDir, command.sizeBytes);
          yield* downloadVerified(command.url, archive, command);
          return yield* unpackedBytes(archive, command.format);
        }).pipe(downloadLock.withPermit);
        if (command.target === "local")
          yield* requireSpace(dirname(spot.stage), unpacked);
        else {
          // Ожидание без блокировок: пока оркестратор ищет место, качают другие.
          job.needsSpace = unpacked;
          yield* emit({
            _tag: "OwnGameNeedsSpace",
            copyId,
            sizeBytes: unpacked,
          });
          yield* Deferred.await(job.grant);
          job.needsSpace = undefined;
          yield* Option.match(config.sharedLibraryDir, {
            onNone: () => fail(NOT_MOUNTED),
            onSome: (root) => requireMounted(root),
          });
        }
        yield* unpackAndMove(command, spot, archive, runFile).pipe(
          unpackLock.withPermit,
        );
      }).pipe(Effect.ensuring(cleanup));
      yield* Effect.logInfo("Own game placed", { copyId });
    });

  const runPlace = (command: PlaceOwnGame, job: Job) =>
    placeCopy(command, job).pipe(
      Effect.andThen(emit({ _tag: "OwnGamePlaced", copyId: command.copyId })),
      Effect.catchTag("PlaceError", (error) =>
        Effect.logWarning("Own game placement failed", {
          copyId: command.copyId,
          reason: error.reason,
        }).pipe(
          Effect.andThen(
            emit({
              _tag: "OwnGamePlaceFailed",
              copyId: command.copyId,
              reason: error.reason,
            }),
          ),
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logError("Own game placement crashed", {
              copyId: command.copyId,
              cause: Cause.pretty(cause),
            }).pipe(
              Effect.andThen(
                emit({
                  _tag: "OwnGamePlaceFailed",
                  copyId: command.copyId,
                  reason: "internal error",
                }),
              ),
            ),
      ),
    );

  const place = (command: PlaceOwnGame) =>
    Effect.gen(function* () {
      const { copyId } = command;
      if (!isValidId(copyId)) {
        yield* Effect.logError("Rejected PlaceOwnGame with an invalid copyId", {
          copyId,
        });
        return yield* emit({
          _tag: "OwnGamePlaceFailed",
          copyId,
          reason: "invalid copy id",
        });
      }
      const running = jobs.get(copyId);
      if (running !== undefined) {
        // Запрос места — не итог и при переподключении теряется: повтор спрашивает снова.
        if (running.needsSpace !== undefined)
          return yield* emit({
            _tag: "OwnGameNeedsSpace",
            copyId,
            sizeBytes: running.needsSpace,
          });
        return yield* Effect.logInfo("PlaceOwnGame dropped: already placing", {
          copyId,
        });
      }
      const nonce = crypto.randomUUID().slice(0, 8);
      const job: Job = {
        grant: Deferred.makeUnsafe<void>(),
        target: command.target,
        nonce,
        needsSpace: undefined,
        fiber: undefined,
      };
      // Регистрация до запуска: волокно, упавшее сразу, иначе снимется раньше записи
      // и оставит в `jobs` мёртвую задачу, которая глушит все повторы.
      jobs.set(copyId, job);
      job.fiber = yield* Effect.forkIn(
        runPlace(command, job).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (jobs.get(copyId) === job) jobs.delete(copyId);
            }),
          ),
        ),
        scope,
      );
      yield* Effect.logInfo("PlaceOwnGame accepted", {
        copyId,
        slug: command.slug,
        version: command.version,
        target: command.target,
        format: command.format,
        sizeBytes: command.sizeBytes,
      });
    });

  const grant = (copyId: string) =>
    Effect.gen(function* () {
      const job = jobs.get(copyId);
      if (job === undefined)
        return yield* Effect.logInfo("GrantOwnGameSpace for no placement", {
          copyId,
        });
      yield* Deferred.succeed(job.grant, undefined);
    });

  const removeCopy = (command: RemoveOwnGame) =>
    Effect.gen(function* () {
      const { copyId } = command;
      // Удаление копии отменяет её раскладку: иначе она появилась бы уже после ответа.
      const placing = jobs.get(copyId)?.fiber;
      if (placing !== undefined) yield* Fiber.interrupt(placing);
      const spot = yield* locate(command);
      if (command.target === "shared")
        yield* clearStages(dirname(spot.stage), copyId);
      if (yield* checkExists(spot.target)) {
        yield* step(
          ["rm", "-rf", "--", spot.trash],
          "Не удалось удалить пакет",
        );
        yield* step(
          ["mkdir", "-p", "--", dirname(spot.trash)],
          "Не удалось удалить пакет",
        );
        // `rename` убирает пакет из скана сразу; долгое `rm -rf` — уже в корзине.
        const moved = yield* check(["mv", "-T", spot.target, spot.trash]);
        if (!moved && (yield* checkExists(spot.target)))
          return yield* fail("Не удалось удалить пакет");
        yield* share.run(["rm", "-rf", "--", spot.trash]).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Emptying own game trash failed", {
              copyId,
              error: error.message,
            }),
          ),
        );
      }
      yield* Effect.logInfo("Own game removed", { copyId });
      yield* emit({ _tag: "OwnGameRemoved", copyId });
    }).pipe(
      Effect.catchTag("PlaceError", (error) =>
        Effect.logWarning("Own game removal failed", {
          copyId: command.copyId,
          reason: error.reason,
        }).pipe(
          Effect.andThen(
            emit({
              _tag: "OwnGameRemoveFailed",
              copyId: command.copyId,
              reason: error.reason,
            }),
          ),
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logError("Own game removal crashed", {
              copyId: command.copyId,
              cause: Cause.pretty(cause),
            }).pipe(
              Effect.andThen(
                emit({
                  _tag: "OwnGameRemoveFailed",
                  copyId: command.copyId,
                  reason: "internal error",
                }),
              ),
            ),
      ),
    );

  const remove = (command: RemoveOwnGame) =>
    Effect.gen(function* () {
      const { copyId } = command;
      if (!isValidId(copyId)) {
        yield* Effect.logError(
          "Rejected RemoveOwnGame with an invalid copyId",
          {
            copyId,
          },
        );
        return yield* emit({
          _tag: "OwnGameRemoveFailed",
          copyId,
          reason: "invalid copy id",
        });
      }
      if (removing.has(copyId))
        return yield* Effect.logInfo(
          "RemoveOwnGame dropped: already removing",
          {
            copyId,
          },
        );
      removing.add(copyId);
      yield* Effect.logInfo("RemoveOwnGame accepted", {
        copyId,
        slug: command.slug,
        version: command.version,
        target: command.target,
      });
      yield* Effect.forkIn(
        removeCopy(command).pipe(
          Effect.ensuring(Effect.sync(() => void removing.delete(copyId))),
        ),
        scope,
      );
    });

  const interruptShared = () =>
    Effect.gen(function* () {
      for (const [, job] of jobs)
        if (job.target === "shared" && job.fiber !== undefined)
          yield* Fiber.interrupt(job.fiber).pipe(
            Effect.timeout(INTERRUPT_TIMEOUT_MS),
            Effect.tapError(() =>
              Effect.logWarning("Interrupt timeout on shared placement"),
            ),
            Effect.orElseSucceed(() => undefined),
          );
    });

  return {
    place,
    grant,
    remove,
    interruptShared,
    reports,
  } satisfies OwnGamePlacerShape;
});

export class OwnGamePlacer extends Context.Service<
  OwnGamePlacer,
  OwnGamePlacerShape
>()("@cg/agent/OwnGamePlacer") {
  static readonly layer = Layer.effect(OwnGamePlacer, make);
}
