// `CG_MODE=install` — `steam -silent` без запуска игры: по заготовке манифеста
// (`StateFlags 1026`) Steam сам ставит игру и её зависимости в upper. Манифест
// читается через `exec cat` (смонтированный overlay виден только изнутри
// контейнера), каталог `downloading` upper-слоя — прямо на хосте.
import { join } from "node:path";
import type { AgentReport, ProfileRef, SteamLoginSeed } from "@cg/rpc";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
  Redacted,
  Result,
  Scope,
} from "effect";
import { AgentConfig, type AgentConfigValues } from "../config";
import {
  DockerClient,
  type DockerClientShape,
  type DockerError,
  isGone,
} from "../DockerClient";
import type { FreeSpaceShape } from "../DiskSpace";
import { startTails, STEAM_LOG_FILES, type TailHandle } from "../logs/tails";
import {
  holdVolumes,
  installLayers,
  type Overlays,
  prepare,
  removeScratch,
  removeVolumes,
  STEAMAPPS_DIR,
  syncApps,
} from "../Overlay";
import { singleFileTar } from "../profile/codec";
import { restoreProfile, saveProfile } from "../profile/HomeProfile";
import { makeRoom } from "../supervisor/keptSessions";
import { sessionPassword } from "../supervisor/specs";
import {
  awaitSteamLogon,
  CONNECTION_LOG,
  connectionLogTail,
} from "../steam/connectionLog";
import { wantsWindowsVersion } from "../steam/gameQuirks";
import { readSteamLibraries } from "../steam/library";
import {
  clearSteamLogin,
  readSteamLogin,
  seedSteamLogin,
  seedWindowsVersion,
} from "../steam/seedContainer";
import { slotToolIds } from "../SteamTools";
import { parseAppManifest } from "../steam/vdf";
import { activeTools } from "../toolsSlots";
import {
  Abort,
  count,
  INSTALL_POLL,
  INSTALL_PROGRESS_LOG_EVERY,
  type InstallGame,
  type InstallJob,
  type InstallState,
  installReasons,
  SILENT_TIMEOUT,
  STALL_TIMEOUT,
} from "./common";
import {
  applyPromotion,
  type DownloadingBytesShape,
  planPromotion,
} from "./disk";
import { abortWith, type Pipeline, type WithServices } from "./pipeline";
import { makeSlowServers } from "./slowServer";
import { copyToolUpdates, keepToolUpdates } from "./toolUpdates";
import {
  type SharedInstall,
  type SharedPublish,
  type SharedResult,
  sharedRuntimeIds,
  steamSharedPlan,
} from "./shared";
import {
  componentProgress,
  installContainerName,
  installSpec,
  manifestName,
  manifestPath,
  stubManifest,
} from "./steamSpec";

/** Частично скачанные файлы цели: растут плавнее манифеста, второй источник процента. */
const downloadingDir = (job: Job) =>
  join(job.overlays.apps.upper, "downloading", String(job.appId));

export interface Job extends InstallJob {
  readonly userId: string;
  readonly profile: ProfileRef | null;
  /** Вход для посева; `null` — оркестратор его не завёл. */
  readonly steamLogin: SteamLoginSeed | null;
  /** Сколько ждать признак входа после старта клиента. */
  readonly steamLoginTimeoutSeconds: number;
  /** Момент сброса входа Steam админом; `undefined` — сброса не было, дом не трогаем. */
  readonly steamLoginResetAt: string | undefined;
  readonly overlays: Overlays;
  /** Общий режим: после скачивания — в хранилище, а не в библиотеку сервера. */
  readonly shared: SharedInstall | undefined;
  /** Инструменты слота: их файлы в upper — копии при записи, а не установка. */
  readonly tools: ReadonlySet<number>;
  /** Вход вписан в этот запуск (для `ProfileCommit.steamLoginSeeded` и предупреждения). */
  seeded: boolean;
  /** Метка вписанного входа (`SteamLoginSeed.putAt`, для `ProfileCommit.steamLoginPutAt`). */
  seedPutAt: string | undefined;
  /**
   * Эхо сброса, по которому агент стёр вход перед стартом
   * (`ProfileCommit.steamLoginResetAt`); `undefined` — стирания в этом запуске не было.
   */
  loginResetAt: string | undefined;
  /** Вход Steam до старта; `undefined` — не прочитан или вписан этим запуском. */
  loginBefore: Redacted.Redacted<string> | undefined;
  /** Хвосты журналов Steam контейнера; `undefined` — ещё не начаты. */
  tails: TailHandle | undefined;
  /**
   * Свой скоуп, не сервисный: fiber хвостов закрываются вместе с установкой на любом
   * исходе, а не только при остановке всего `Installer`.
   */
  readonly scope: Scope.Closeable;
}

export interface SteamPipelineDeps {
  readonly config: AgentConfigValues;
  readonly docker: DockerClientShape;
  readonly freeSpace: FreeSpaceShape;
  readonly measureDownloading: DownloadingBytesShape;
  /** Скоуп сервиса: в нём живут фоновые установки. */
  readonly scope: Scope.Scope;
  readonly withServices: WithServices;
  readonly state: InstallState;
  readonly emit: (report: AgentReport) => Effect.Effect<void>;
  readonly failed: (jobId: string, reason: string) => Effect.Effect<void>;
  readonly pipeline: Pipeline;
  readonly sharedPublish: SharedPublish;
}

export const makeSteamPipeline = (deps: SteamPipelineDeps) => {
  const {
    config,
    docker,
    freeSpace,
    measureDownloading,
    scope,
    withServices,
    emit,
    failed,
  } = deps;
  const {
    release,
    cleanupLogged,
    enterFinishing,
    stopAndRemove,
    removeContainer,
    ensureTemplate,
    runLifecycle,
  } = deps.pipeline;

  const slowServers = makeSlowServers({ config, docker });

  /** Поля манифеста цели; файла нет или он не читается — `undefined`. */
  const readManifest = (job: Job) =>
    docker.exec(job.name, ["cat", manifestPath(job.appId)]).pipe(
      Effect.map(({ exitCode, stdout }) =>
        exitCode === 0 ? parseAppManifest(stdout) : undefined,
      ),
      Effect.catchIf(isGone, (cause) =>
        Effect.fail(new Abort({ reason: installReasons.containerGone, cause })),
      ),
      Effect.catchTag("DockerError", (error: DockerError) =>
        Effect.logWarning("Reading the app manifest failed", {
          jobId: job.jobId,
          error: error.message,
        }).pipe(Effect.as(undefined)),
      ),
    );

  /**
   * Все манифесты, не только цели: перед целью Steam качает зависимости (Proton,
   * Steam Linux Runtime) в их собственные манифесты. `undefined` — не прочиталось.
   */
  const readActivity = (job: Job) =>
    docker
      .exec(job.name, [
        "sh",
        "-c",
        `grep -sHE '"(StateFlags|BytesDownloaded|BytesToDownload|BytesStaged|BytesToStage)"' ${STEAMAPPS_DIR}/appmanifest_*.acf`,
      ])
      .pipe(
        Effect.map(({ stdout }) => stdout),
        Effect.catchTag("DockerError", (error: DockerError) =>
          Effect.logWarning("Reading app manifests failed", {
            jobId: job.jobId,
            error: error.message,
          }).pipe(Effect.as(undefined)),
        ),
      );

  /**
   * Ходом считается и распаковка (`BytesStaged`: после загрузки Steam распаковывает
   * и проверяет), изменения манифестов зависимостей и размер `downloadingDir`.
   *
   * Процент — максимум из манифеста (обновляется редко и скачками) и доли
   * `downloadingDir` от `BytesToStage`, не меньше уже отданного: пока файлы переезжают,
   * полоска не должна прыгать назад.
   * Потолок `BytesToDownload` — последним: Steam может пересчитать его меньше
   * прежнего, и отчёт должен упасть вместе с ним, а не вылезти за 100 %.
   */
  const watch = (job: Job) =>
    Effect.gen(function* () {
      let lastBytes: string | undefined;
      let lastState: string | undefined;
      let lastActivity: string | undefined;
      let lastDownloading: number | undefined;
      let lastReported: number | undefined;
      let downloadStarted = false;
      const components = new Set<number>();
      let componentsStarted = false;
      let lastComponentBytes: string | undefined;
      let changedAt = yield* Clock.currentTimeMillis;
      let resetAt = changedAt;
      // bytesPerMinute — от предыдущего лога «Install progress» по большему из байтов
      // манифеста и каталога загрузки: манифест может стоять, пока каталог растёт.
      let lastLoggedAt = changedAt;
      let lastLoggedBytes: number | undefined;
      let loggedBaseline = false;
      while (true) {
        const fields = yield* readManifest(job);
        if (fields?.StateFlags === "4") return fields;
        const activity = yield* readActivity(job);
        const now = yield* Clock.currentTimeMillis;
        const manifestBytes = count(fields?.BytesDownloaded);
        const bytesTotal = count(fields?.BytesToDownload);
        if (!loggedBaseline) {
          // Отсчёт от старта опроса: иначе первая строка лога была бы без скорости.
          loggedBaseline = true;
          lastLoggedBytes = Math.max(
            manifestBytes ?? 0,
            yield* measureDownloading(downloadingDir(job)),
          );
        }
        // Манифеста нет — в логе везде null.
        const manifestLogFields = () => ({
          bytesDownloaded: manifestBytes ?? null,
          bytesToDownload: bytesTotal ?? null,
          bytesStaged: count(fields?.BytesStaged) ?? null,
          bytesToStage: count(fields?.BytesToStage) ?? null,
          stateFlags: fields?.StateFlags ?? null,
        });
        if (manifestBytes !== undefined && bytesTotal !== undefined) {
          let bytesDownloaded = manifestBytes;
          if (bytesTotal > 0 && !downloadStarted) {
            downloadStarted = true;
            yield* emit({
              _tag: "InstallStage",
              jobId: job.jobId,
              stage: "downloading",
            });
          }
          if (bytesTotal > 0) {
            const downloading = yield* measureDownloading(downloadingDir(job));
            // Steam может не трогать манифест всю загрузку (CS2: BytesDownloaded = 0
            // на 60 ГБ), поэтому ход — это и рост каталога загрузки.
            if (downloading !== lastDownloading) {
              lastDownloading = downloading;
              changedAt = now;
            }
            // На диске файлы распакованы, а BytesToDownload — сжатый размер (Deadlock:
            // 39 и 15 ГБ): без пересчёта полоска дошла бы до 100 % на полпути.
            const bytesToStage = count(fields?.BytesToStage) ?? 0;
            const unpackedShare =
              bytesToStage > 0
                ? Math.floor((downloading / bytesToStage) * bytesTotal)
                : downloading;
            bytesDownloaded = Math.max(bytesDownloaded, unpackedShare);
            bytesDownloaded = Math.max(bytesDownloaded, lastReported ?? 0);
            bytesDownloaded = Math.min(bytesDownloaded, bytesTotal);
            lastReported = bytesDownloaded;
          }
          const bytes = `${bytesDownloaded}/${bytesTotal}`;
          // Пока идут компоненты, нули цели не перебивают их процент.
          if (bytes !== lastBytes && (downloadStarted || !componentsStarted)) {
            lastBytes = bytes;
            yield* emit({
              _tag: "InstallProgress",
              jobId: job.jobId,
              bytesDownloaded,
              bytesTotal,
            });
          }
        }
        if (!downloadStarted && activity !== undefined) {
          const progress = componentProgress(activity, job.appId, components);
          if (progress !== undefined) {
            if (!componentsStarted) {
              componentsStarted = true;
              yield* emit({
                _tag: "InstallStage",
                jobId: job.jobId,
                stage: "components",
              });
            }
            const bytes = `${progress.bytesDone}/${progress.bytesTotal}`;
            if (bytes !== lastComponentBytes) {
              lastComponentBytes = bytes;
              yield* emit({
                _tag: "InstallProgress",
                jobId: job.jobId,
                bytesDownloaded: progress.bytesDone,
                bytesTotal: progress.bytesTotal,
              });
            }
          }
        }
        if (
          now - lastLoggedAt >=
          Duration.toMillis(INSTALL_PROGRESS_LOG_EVERY)
        ) {
          const downloadingBytesNow = yield* measureDownloading(
            downloadingDir(job),
          );
          const loggedBytes = Math.max(manifestBytes ?? 0, downloadingBytesNow);
          const bytesPerMinute =
            lastLoggedBytes !== undefined
              ? loggedBytes - lastLoggedBytes
              : null;
          yield* Effect.logInfo("Install progress", {
            jobId: job.jobId,
            appId: job.appId,
            ...manifestLogFields(),
            downloadingBytes: downloadingBytesNow,
            bytesPerMinute,
          });
          lastLoggedAt = now;
          lastLoggedBytes = loggedBytes;
        }
        if (fields !== undefined) {
          const state = [
            fields.BytesDownloaded,
            fields.BytesToDownload,
            fields.BytesStaged,
            fields.BytesToStage,
            fields.StateFlags,
          ].join("|");
          if (state !== lastState) {
            lastState = state;
            changedAt = now;
          }
        }
        if (activity !== undefined && activity !== lastActivity) {
          lastActivity = activity;
          changedAt = now;
        }
        if (now - changedAt >= Duration.toMillis(STALL_TIMEOUT)) {
          const downloadingBytesNow = yield* measureDownloading(
            downloadingDir(job),
          );
          yield* Effect.logWarning("Install stalled", {
            jobId: job.jobId,
            appId: job.appId,
            ...manifestLogFields(),
            downloadingBytes: downloadingBytesNow,
            stalledForSeconds: Math.floor((now - changedAt) / 1000),
          });
          return yield* new Abort({ reason: installReasons.stalled });
        }
        if (
          now - Math.max(changedAt, resetAt) >=
          Duration.toMillis(SILENT_TIMEOUT)
        ) {
          resetAt = now;
          yield* slowServers.resetConnections(job.jobId, job.name);
        }
        yield* Effect.sleep(INSTALL_POLL);
      }
    });

  /**
   * `offset` в байтах: журнал дописывается, а не перезаписывается, и строки шаблона
   * клиента до смещения не считаются. Сбой чтения — только лог, опрос повторит.
   */
  const readConnectionLog = (job: Job, offset: number) =>
    docker.exec(job.name, connectionLogTail(offset)).pipe(
      Effect.map(({ stdout }) => stdout),
      Effect.catchIf(isGone, (cause) =>
        Effect.fail(new Abort({ reason: installReasons.containerGone, cause })),
      ),
      Effect.catchTag("DockerError", (error: DockerError) =>
        Effect.logWarning("Reading the Steam connection log failed", {
          jobId: job.jobId,
          error: error.message,
        }).pipe(Effect.as("")),
      ),
    );

  /**
   * Журнал так и не пошёл — `stalled`, это не отказ во входе. Не принят вписанный
   * этим запуском вход — предупреждение: владелец узнает о поломке формата.
   */
  const waitForSteamLogon = (job: Job, offset: number) =>
    Effect.gen(function* () {
      const outcome = yield* awaitSteamLogon({
        read: readConnectionLog(job, offset),
        poll: INSTALL_POLL,
        logTimeout: STALL_TIMEOUT,
        loginTimeout: Duration.seconds(job.steamLoginTimeoutSeconds),
      });
      if (outcome === "ok") return;
      if (outcome === "noLog")
        return yield* new Abort({ reason: installReasons.stalled });
      if (job.seeded)
        yield* Effect.logWarning("Seeded Steam login was not accepted", {
          jobId: job.jobId,
          userId: job.userId,
        });
      return yield* new Abort({ reason: installReasons.steamLogin });
    });

  /**
   * Порядок: слои → контейнер → профиль → посев входа → заготовка манифеста →
   * смещение журнала → старт → вход Steam → загрузка.
   */
  const download = (job: Job) =>
    Effect.gen(function* () {
      yield* emit({
        _tag: "InstallStage",
        jobId: job.jobId,
        stage: "preparing",
      });
      const startFailed = abortWith(installReasons.dockerStart);
      yield* prepare(job.overlays).pipe(
        withServices,
        Effect.mapError(startFailed),
      );
      yield* docker
        .create(installSpec(config, job, sessionPassword()))
        .pipe(Effect.mapError(startFailed));
      // Профиль, посев входа, манифест, журнал и старт — по одному монтированию
      // volatile-слоя клиента.
      const { from, logOffset } = yield* Effect.scoped(
        Effect.gen(function* () {
          // withServices заменил бы весь контекст вместе со Scope.
          yield* holdVolumes(job.overlays).pipe(
            Effect.provideService(AgentConfig, config),
            Effect.provideService(DockerClient, docker),
            Effect.mapError(startFailed),
          );
          const from = yield* restoreProfile({
            container: job.name,
            userId: job.userId,
            profile: job.profile,
          }).pipe(
            withServices,
            Effect.mapError(abortWith(installReasons.profileRestore)),
          );
          if (job.steamLoginResetAt !== undefined) {
            yield* clearSteamLogin({ container: job.name }).pipe(
              withServices,
              Effect.mapError(abortWith(installReasons.profileRestore)),
            );
            job.loginResetAt = job.steamLoginResetAt;
          }
          // Без входа установщик ждал бы невидимый QR и держал единственный слот
          // до STEAM_CLIENT_START_TIMEOUT. Стирание входа здесь безвредно: `fail`
          // профиль не коммитит, том просто уберут.
          if (
            job.steamLogin === null &&
            (from === "empty" || job.loginResetAt !== undefined)
          )
            return yield* new Abort({ reason: installReasons.steamLogin });
          if (job.steamLogin !== null) {
            yield* seedSteamLogin({
              container: job.name,
              seed: job.steamLogin,
            }).pipe(
              withServices,
              Effect.mapError(abortWith(installReasons.profileRestore)),
            );
            job.seeded = true;
            job.seedPutAt = job.steamLogin.putAt;
          }
          if (
            from === "profile" &&
            !job.seeded &&
            job.loginResetAt === undefined
          )
            job.loginBefore = yield* steamLoginOf(job);
          if (wantsWindowsVersion(job.appId))
            yield* seedWindowsVersion({
              container: job.name,
              appId: job.appId,
              use: true,
            }).pipe(withServices, Effect.mapError(startFailed));
          const mtime = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          yield* docker
            .putArchive(
              job.name,
              STEAMAPPS_DIR,
              singleFileTar(
                manifestName(job.appId),
                new TextEncoder().encode(stubManifest(job.appId)),
                { uid: 1000, gid: 1000, mode: 0o644, mtime },
              ),
            )
            .pipe(Effect.mapError(startFailed));
          // Overlay дома уже смонтирован (его lower — общий шаблон клиента):
          // журнал может содержать старые строки до старта этого контейнера.
          const logOffset = yield* docker
            .archiveSize(job.name, CONNECTION_LOG)
            .pipe(
              Effect.catchIf(isGone, () => Effect.succeed(0)),
              Effect.mapError(startFailed),
            );
          yield* docker.start(job.name).pipe(Effect.mapError(startFailed));
          return { from, logOffset };
        }),
      );
      yield* Effect.logInfo("Installer container started", {
        jobId: job.jobId,
        appId: job.appId,
        profile: from,
        steamLoginSeeded: job.seeded,
        steamLoginCleared: job.loginResetAt !== undefined,
      });
      job.tails = yield* startTails({
        container: job.name,
        overlays: job.overlays,
        files: STEAM_LOG_FILES.install,
        meta: { installJobId: job.jobId },
        fromNow: false,
      }).pipe(
        Effect.provideService(DockerClient, docker),
        Effect.provideService(Scope.Scope, job.scope),
      );
      yield* slowServers.avoidKnown(job.jobId, job.name);
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "login" });
      yield* waitForSteamLogon(job, logOffset);
      // После входа Steam ещё десятки секунд готовится (данные библиотеки, общие
      // компоненты Windows): `downloading` — когда у цели появится размер загрузки.
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "library" });
      return yield* Effect.raceFirst(
        watch(job),
        slowServers
          .guard(job.jobId, job.name)
          .pipe(Effect.andThen(Effect.never)),
      );
    });

  const steamLoginOf = (job: Job) =>
    readSteamLogin(job.name).pipe(
      withServices,
      Effect.catchTag("SeedError", (error) =>
        Effect.logWarning("Reading the Steam login failed", {
          jobId: job.jobId,
          error: error.message,
        }).pipe(Effect.as(undefined)),
      ),
    );

  /**
   * Установка меняет в профиле только кеши Steam и — изредка — токен входа. Ради кешей
   * сотни мегабайт сохранений не выгружаем: игрок всё это время ждёт запуска.
   */
  const loginUnchanged = (job: Job) =>
    Effect.suspend(() => {
      const before = job.loginBefore;
      if (before === undefined) return Effect.succeed(false);
      return Effect.map(
        steamLoginOf(job),
        (after) =>
          after !== undefined &&
          Redacted.value(after) === Redacted.value(before),
      );
    });

  /**
   * Порядок: профиль → контейнер и тома (overlay размонтирован) → перенос → шаблон
   * префикса → `InstallFinished` → scratch. Профиль не сохранён — только лог:
   * следующая сессия возьмёт предыдущую версию, игра в библиотеке нужнее.
   */
  const finish = (job: Job, manifest: Record<string, string>) =>
    Effect.gen(function* () {
      yield* enterFinishing(job);
      const sizeBytes = count(manifest.SizeOnDisk) ?? 0;
      const buildId = manifest.buildid ?? "";
      const saved = yield* saveProfile({
        container: job.name,
        userId: job.userId,
        baseVersion: job.profile?.version ?? null,
        steamLoginSeeded: job.seeded,
        steamLibraries: readSteamLibraries(job.name),
        unchanged: loginUnchanged(job),
        ...(job.seedPutAt !== undefined
          ? { steamLoginPutAt: job.seedPutAt }
          : {}),
        ...(job.loginResetAt !== undefined
          ? { steamLoginResetAt: job.loginResetAt }
          : {}),
      }).pipe(withServices, Effect.result);
      if (Result.isFailure(saved))
        yield* Effect.logError("profile-unsaved", {
          jobId: job.jobId,
          userId: job.userId,
          stage: saved.failure.stage,
          error: saved.failure.message,
        });
      const toolUpdates =
        job.shared === undefined
          ? yield* copyToolUpdates(job.name).pipe(withServices)
          : [];
      // Хвосты дочитываются до остановки: иначе последние строки Steam потеряются.
      yield* job.tails?.finish ?? Effect.void;
      yield* stopAndRemove(job.name);
      yield* removeVolumes(job.overlays).pipe(
        withServices,
        Effect.mapError(abortWith(installReasons.stop)),
      );
      const { upper } = job.overlays.apps;
      // Не `apps.lower`: под библиотекой могут лежать рантаймы хранилища.
      const lower = join(config.libraryDir, "steamapps");
      const promoteFailed = abortWith(installReasons.promote);
      const plan = yield* Effect.try({
        try: () =>
          planPromotion(
            upper,
            lower,
            job.shared === undefined ? job.tools : sharedRuntimeIds(job.shared),
          ),
        catch: promoteFailed,
      });
      if (
        !plan.moves.some((move) => move.appId === job.appId) &&
        !plan.existing.includes(job.appId)
      )
        return yield* promoteFailed(
          `app ${job.appId} is not unpacked in the install layer`,
        );
      if (plan.moves.length > 0)
        yield* syncApps(job.overlays).pipe(
          withServices,
          Effect.mapError(promoteFailed),
        );
      yield* Effect.try({
        try: () => applyPromotion(plan, lower),
        catch: promoteFailed,
      });
      // Первая сессия игрока — уже с шаблоном (без `sync()` Proton в ней).
      const prefixTemplate = yield* ensureTemplate(job.appId);
      let published: SharedResult | undefined;
      if (job.shared !== undefined) {
        const sharedPlan = yield* Effect.try({
          try: () =>
            steamSharedPlan({
              config,
              jobId: job.jobId,
              appId: job.appId,
              promotion: plan,
            }),
          catch: abortWith(installReasons.publish),
        });
        published = yield* deps.sharedPublish.publish(job, sharedPlan);
      }
      yield* Effect.logInfo("Install finished", {
        jobId: job.jobId,
        appId: job.appId,
        promoted: plan.moves.map((move) => move.appId),
        alreadyInLibrary: plan.existing,
        sizeBytes,
        buildId,
        profileSaved: Result.isSuccess(saved),
        prefixTemplate,
        shared: published?.shared.path,
      });
      // Установщик свободен до отчёта: оркестратор может сразу прислать следующую.
      release(job);
      yield* emit(
        published === undefined
          ? { _tag: "InstallFinished", jobId: job.jobId, sizeBytes, buildId }
          : {
              _tag: "InstallFinished",
              jobId: job.jobId,
              // Версия без `buildid` всё равно получает свою папку.
              sizeBytes: published.sizeBytes,
              buildId: buildId || job.jobId,
              shared: published.shared,
            },
      );
      // После отчёта: игрок этих копий не ждёт.
      if (toolUpdates.length > 0)
        yield* syncApps(job.overlays).pipe(
          withServices,
          Effect.andThen(keepToolUpdates(config, upper, toolUpdates)),
          Effect.catchTag("OverlayError", (error) =>
            Effect.logWarning("Keeping Steam tool updates failed", {
              error: error.message,
            }),
          ),
        );
      yield* removeScratch(job.overlays).pipe(
        withServices,
        Effect.catchTag("OverlayError", (error) =>
          Effect.logWarning("Removing install scratch failed", {
            jobId: job.jobId,
            error: error.message,
          }),
        ),
      );
    });

  /** Сбой/отмена: контейнер, тома и scratch убрать (библиотеку не трогаем), `InstallFailed`. */
  const fail = (job: Job, abort: Abort) =>
    Effect.gen(function* () {
      yield* Effect.logError("Install failed", {
        jobId: job.jobId,
        appId: job.appId,
        reason: abort.reason,
        cause: abort.cause,
      });
      // До удаления контейнера — дочитать хвосты журналов (best-effort).
      yield* job.tails?.finish ?? Effect.void;
      const removed = yield* removeContainer(
        job,
        "Removing installer container failed",
      );
      // Контейнер не удалён — его тома смонтированы: слои не трогаем (уберёт старт агента).
      if (removed) yield* cleanupLogged(job.overlays);
      release(job);
      yield* failed(job.jobId, abort.reason);
    });

  const lifecycle = (job: Job) =>
    runLifecycle(job, { download, finish, fail }).pipe(
      // На случай прерывания fiber при завершении агента, минуя `fail`/`finish`:
      // fiber хвостов не остаются висеть.
      Effect.ensuring(Scope.close(job.scope, Exit.void)),
    );

  const start = (command: InstallGame) =>
    Effect.gen(function* () {
      // Игра качается в INSTALL_SCRATCH_DIR (та же ФС, что библиотека), клиент
      // Steam установщика пишет в SCRATCH_DIR: запас нужен на обеих ФС.
      const scratchRoot = Option.getOrElse(config.installScratchDir, () => "");
      for (const dir of [scratchRoot, config.scratchDir])
        if (!(yield* makeRoom(freeSpace, dir).pipe(withServices)))
          return yield* failed(command.jobId, installReasons.noSpace);
      // В хранилище уходят рантаймы, скачанные установкой: со слотом качать было бы нечего.
      const tools =
        command.shared === undefined ? activeTools(config) : undefined;
      const job: Job = {
        jobId: command.jobId,
        appId: command.appId,
        userId: command.userId,
        profile: command.profile,
        steamLogin: command.steamLogin,
        steamLoginTimeoutSeconds: command.steamLoginTimeoutSeconds,
        steamLoginResetAt: command.steamLoginResetAt,
        name: installContainerName(command.jobId),
        overlays: installLayers(
          config,
          command.jobId,
          command.shared?.runtimes.map((path) => `${path}/steamapps`),
          tools,
        ),
        shared: command.shared,
        tools: slotToolIds(tools),
        cancelRequested: yield* Deferred.make<void>(),
        phase: "downloading",
        publishGrant: undefined,
        seeded: false,
        seedPutAt: undefined,
        loginResetAt: undefined,
        loginBefore: undefined,
        tails: undefined,
        scope: yield* Scope.make(),
      };
      deps.state.current = job;
      yield* Effect.logInfo("InstallGame accepted", {
        jobId: job.jobId,
        appId: job.appId,
        profileVersion: job.profile?.version ?? null,
      });
      yield* Effect.forkIn(lifecycle(job), scope);
    });

  return { start };
};
