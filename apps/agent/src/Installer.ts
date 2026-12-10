// Installer (роль gamestore): установка игры в общую библиотеку без участия
// пользователя. Контейнер образа сессии в режиме установки (`CG_MODE=install`:
// `steam -silent` без запуска игры) с профилем пользователя и overlay-слоями
// поверх клиента Steam и библиотеки; в `steamapps` до старта кладётся заготовка
// манифеста со `StateFlags 1026` — Steam сам ставит игру (и её зависимости) в
// upper. Прогресс — из манифеста (`exec cat`, агент не читает upper
// смонтированного overlay изнутри контейнера), для плавности — ещё и размер
// каталога `downloading` upper-слоя (его агент читает прямо на хосте, не через
// exec). Готово → профиль сохраняется, контейнер и тома удаляются, новые
// приложения переносятся `rename` из upper в библиотеку. Одна установка за раз.
// Он же удаляет игры из библиотеки (`DeleteGame`, `GameRemoval.ts`): установка
// и удаление одной игры не идут одновременно.
import {
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import {
  type AgentReport,
  type ProfileRef,
  type SteamLoginSeed,
} from "@cg/rpc";
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Result,
  Scope,
  Semaphore,
} from "effect";
import { AgentConfig } from "./config";
import {
  DockerClient,
  type DockerError,
  isGone,
} from "./DockerClient";
import { FreeSpace, hasFreeSpace } from "./DiskSpace";
import {
  findEgsGame,
} from "./egs/EgsGames";
import {
  emptyTrash,
  moveToTrash,
  planEgsRemoval,
  planRemoval,
  removalError,
  TrashMoveError,
} from "./GameRemoval";
import { isValidId } from "./ids";
import { startTails, STEAM_LOG_FILES, type TailHandle } from "./logs/tails";
import {
  holdName,
  holdVolumes,
  INSTALL_CLIENT_DIR,
  installLayers,
  type Overlays,
  prepare,
  removeScratch,
  removeVolumes,
  STEAMAPPS_DIR,
} from "./Overlay";
import { PrefixTemplates, TEMPLATE_INSTALL_WAIT } from "./PrefixTemplate";
import { singleFileTar } from "./profile/codec";
import { restoreProfile, saveProfile } from "./profile/HomeProfile";
import {
  STOP_TIMEOUT_SEC,
  sessionPassword,
} from "./SessionSupervisor";
import {
  awaitSteamLogon,
  CONNECTION_LOG,
  connectionLogTail,
} from "./steam/connectionLog";
import { clearSteamLogin, seedSteamLogin } from "./steam/seedContainer";
import { parseAppManifest } from "./steam/vdf";
import {
  Abort,
  count,
  deleteReasons,
  INSTALL_LABEL,
  INSTALL_POLL,
  type InstallerShape,
  type InstallGame,
  type InstallState,
  installReasons,
  STALL_TIMEOUT,
  INSTALL_PROGRESS_LOG_EVERY,
} from "./installer/common";
import {
  applyPromotion,
  DownloadingBytes,
  isMissing,
  planPromotion,
} from "./installer/disk";
import { makeEgsPipeline } from "./installer/egs";
import { makePipeline, type Services } from "./installer/pipeline";
import {
  componentProgress,
  installContainerName,
  installSpec,
  manifestName,
  manifestPath,
  stubManifest,
} from "./installer/steamSpec";

export {
  deleteReasons,
  INSTALL_LABEL,
  INSTALL_POLL,
  INSTALL_PROGRESS_LOG_EVERY,
  type InstallerShape,
  installReasons,
  STALL_TIMEOUT,
} from "./installer/common";
export {
  applyPromotion,
  DownloadingBytes,
  type DownloadingBytesShape,
  downloadingBytes,
  planPromotion,
  type Promotion,
  type PromotionPlan,
} from "./installer/disk";
export {
  componentProgress,
  installContainerName,
  installSpec,
  manifestPath,
  stubManifest,
} from "./installer/steamSpec";

/** Разбор манифеста перенесён в `steam/vdf.ts` (его читает и `PrefixTemplate`). */
export { parseAppManifest };

/**
 * Каталог частично скачанных файлов целевого приложения в upper apps-слоя
 * (внутри `steamapps`, рядом с `common`): `<apps upper>/downloading/<appId>`.
 * Второй, более плавный источник процента вместе с манифестом.
 */
const downloadingDir = (job: Job) =>
  join(job.overlays.apps.upper, "downloading", String(job.appId));


interface Job {
  readonly jobId: string;
  readonly appId: number;
  readonly userId: string;
  readonly profile: ProfileRef | null;
  /** Вход для посева (спека §5.3); `null` — оркестратор его не завёл. */
  readonly steamLogin: SteamLoginSeed | null;
  /** Сколько ждать признак входа после старта клиента (спека §5.4). */
  readonly steamLoginTimeoutSeconds: number;
  /**
   * Момент сброса входа Steam админом (`steamLoginResetAt` команды);
   * `undefined` — сброса не было, агент его дом не трогает.
   */
  readonly steamLoginResetAt: string | undefined;
  readonly name: string;
  readonly overlays: Overlays;
  /** Пришёл `CancelInstall`. */
  readonly cancelRequested: Deferred.Deferred<void>;
  /** `finishing` — игра скачана: отмена больше не принимается. */
  phase: "downloading" | "finishing";
  /** Вход §4 вписан в этот запуск (для `ProfileCommit.steamLoginSeeded` и предупреждения). */
  seeded: boolean;
  /** Метка вписанного входа (`SteamLoginSeed.putAt`, для `ProfileCommit.steamLoginPutAt`). */
  seedPutAt: string | undefined;
  /**
   * Момент сброса входа Steam, эхом которого агент стёр вход перед стартом
   * (для `ProfileCommit.steamLoginResetAt`); `undefined` — стирания в этом
   * запуске не было.
   */
  loginResetAt: string | undefined;
  /** Хвосты журналов Steam контейнера (Task 6); `undefined` — ещё не начаты. */
  tails: TailHandle | undefined;
  /**
   * Свой скоуп на эту установку (не общий сервисный `scope`): форкнутые в
   * нём fiber хвостов (`startTails`) закрываются вместе с установкой на
   * любом исходе — успех, ошибка, отмена, завершение агента, — а не только
   * когда сервис `Installer` целиком останавливается (ревью Task 6,
   * Issue #2).
   */
  readonly scope: Scope.Closeable;
}

const make = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const docker = yield* DockerClient;
  const freeSpace = yield* FreeSpace;
  const measureDownloading = yield* DownloadingBytes;
  const templates = yield* PrefixTemplates;
  const scope = yield* Effect.scope;
  const services = yield* Effect.context<Services>();
  const withServices = <A, E>(effect: Effect.Effect<A, E, Services>) =>
    Effect.provideContext(effect, services);
  const reports = yield* Queue.unbounded<AgentReport>();
  const emit = (report: AgentReport) =>
    Queue.offer(reports, report).pipe(Effect.asVoid);
  const failed = (jobId: string, reason: string) =>
    emit({ _tag: "InstallFailed", jobId, reason });
  const state: InstallState = { current: undefined };
  const clearTrash = emptyTrash.pipe(
    Effect.provideService(AgentConfig, config),
    Effect.provideService(DockerClient, docker),
  );
  const pipeline = makePipeline({
    docker,
    templates,
    withServices,
    state,
    emit,
  });
  const { release, cleanupLogged } = pipeline;
  const egs = makeEgsPipeline({
    config,
    docker,
    freeSpace,
    scope,
    state,
    emit,
    failed,
    clearTrash,
    pipeline,
  });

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
   * Строки байтов и состояния всех `appmanifest_*.acf` в `steamapps` одним
   * exec: Steam перед целью качает зависимости (Proton, Steam Linux Runtime) в
   * их собственные манифесты. Не прочиталось — `undefined` (хода нет).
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
   * Опрос манифеста цели: этап `downloading`, как только у цели появился
   * размер загрузки, `InstallProgress` при изменении байтов загрузки, итог
   * — поля манифеста со `StateFlags 4`. Ход установки — любое изменение байтов
   * загрузки и распаковки (`BytesStaged`: после загрузки Steam распаковывает и
   * проверяет) или `StateFlags`, а также любое изменение байтов/состояния
   * других манифестов (зависимости); хода нет STALL_TIMEOUT — `Abort`.
   *
   * Процент (спека §4.3): манифест обновляется редко и скачками — вместе с
   * ним берём размер `downloadingDir` (растёт плавнее) и отдаём максимум из
   * двух, не меньше уже отданного в этой задаче (временная гонка — файлы ещё
   * не переехали в манифест/общую библиотеку — не должна дёргать полоску
   * назад). Ограничение `BytesToDownload` — последним шагом, после «не
   * меньше»: Steam может пересчитать сам `BytesToDownload` меньше прежнего, и
   * тогда отчёт должен упасть вместе с ним, а не вылезти за 100%.
   * `BytesToDownload` пока неизвестен или 0 — как раньше, прямое значение
   * манифеста.
   */
  const watch = (job: Job) =>
    Effect.gen(function* () {
      let lastBytes: string | undefined;
      let lastState: string | undefined;
      let lastActivity: string | undefined;
      let lastReported: number | undefined;
      let downloadStarted = false;
      // Общие компоненты до загрузки игры (`componentProgress`).
      const components = new Set<number>();
      let componentsStarted = false;
      let lastComponentBytes: string | undefined;
      let changedAt = yield* Clock.currentTimeMillis;
      // Раз в минуту — «Install progress»; bytesPerMinute считаем от
      // предыдущего такого лога (а не от каждого опроса манифеста) по большему
      // из байтов манифеста и каталога загрузки: манифест обновляется редко и
      // может стоять на месте, пока каталог растёт.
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
          // Точка отсчёта для bytesPerMinute — байты на старте опроса, а не
          // на первом логе (иначе первая строка всегда была бы без скорости).
          loggedBaseline = true;
          lastLoggedBytes = Math.max(
            manifestBytes ?? 0,
            yield* measureDownloading(downloadingDir(job)),
          );
        }
        // Поля манифеста для «Install progress»/«Install stalled»; манифеста
        // нет — везде null.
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
            bytesDownloaded = Math.max(bytesDownloaded, downloading);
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
            lastLoggedBytes !== undefined ? loggedBytes - lastLoggedBytes : null;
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
        yield* Effect.sleep(INSTALL_POLL);
      }
    });

  /**
   * Журнал подключения после `offset` байт (журнал дописывается, а не
   * перезаписывается — старые строки шаблона клиента до этого смещения не
   * считаются); контейнера нет — `Abort(containerGone)`, иначе сбой — только
   * лог (следующий опрос попробует снова).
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
   * Ждёт признак входа Steam (`awaitSteamLogon`, фазы и таймауты — там):
   * журнал так и не пошёл за STALL_TIMEOUT — `Abort(stalled)` (это не отказ
   * во входе); вход не принят — `Abort(steamLogin)`, и если вход был вписан
   * этим запуском, предупреждение в лог (владелец узнает о поломке формата).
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
   * Слои → контейнер → профиль (нет профиля и входа — сразу `steamLogin`) →
   * посев входа (есть что сеять) → заготовка манифеста → смещение журнала →
   * старт → ждём вход Steam → загрузка. Этапы для экрана загрузки (спека §2,
   * §4.3): `preparing` сразу, `login` перед ожиданием входа, `downloading` —
   * как только Steam вошёл.
   */
  const download = (job: Job) =>
    Effect.gen(function* () {
      yield* emit({
        _tag: "InstallStage",
        jobId: job.jobId,
        stage: "preparing",
      });
      const startFailed = (cause: unknown) =>
        new Abort({ reason: installReasons.dockerStart, cause });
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
            Effect.mapError(
              (cause) =>
                new Abort({ reason: installReasons.profileRestore, cause }),
            ),
          );
          if (job.steamLoginResetAt !== undefined) {
            yield* clearSteamLogin({ container: job.name }).pipe(
              withServices,
              Effect.mapError(
                (cause) =>
                  new Abort({ reason: installReasons.profileRestore, cause }),
              ),
            );
            job.loginResetAt = job.steamLoginResetAt;
          }
          // Пустой дом и нечем войти, или этот запуск сам стёр вход и нового
          // посева нет, — установщик без входа ждал бы QR, которого никто не
          // видит. Без этой проверки он держал бы единственный слот установки
          // gamestore-воркера до STEAM_CLIENT_START_TIMEOUT. Коммита профиля
          // при Abort не происходит (`fail` его не делает), так что стирание
          // и его эхо в этой ветке ни на что не влияют — том просто уберут.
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
              Effect.mapError(
                (cause) =>
                  new Abort({ reason: installReasons.profileRestore, cause }),
              ),
            );
            job.seeded = true;
            job.seedPutAt = job.steamLogin.putAt;
          }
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
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "login" });
      yield* waitForSteamLogon(job, logOffset);
      // Вход принят, но до скачивания Steam ещё десятки секунд готовится
      // (данные библиотеки, общие компоненты Windows): `downloading` — когда у
      // цели появится размер загрузки (`watch`).
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "library" });
      return yield* watch(job);
    });

  /**
   * Игра скачана: профиль → контейнер и тома (overlay размонтирован) → перенос
   * новых приложений → шаблон префикса Proton (ждём не дольше
   * `TEMPLATE_INSTALL_WAIT`, дальше он собирается в фоне) → `InstallFinished` →
   * scratch. Профиль не сохранён — только лог: следующая сессия возьмёт
   * предыдущую версию, игра в библиотеке нужнее.
   */
  const finish = (job: Job, manifest: Record<string, string>) =>
    Effect.gen(function* () {
      job.phase = "finishing";
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "moving" });
      const sizeBytes = count(manifest.SizeOnDisk) ?? 0;
      const buildId = manifest.buildid ?? "";
      const saved = yield* saveProfile({
        container: job.name,
        userId: job.userId,
        baseVersion: job.profile?.version ?? null,
        steamLoginSeeded: job.seeded,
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
      // Хвосты журналов дочитываются до конца раньше остановки контейнера —
      // иначе последние строки Steam и его stdout/stderr потеряются.
      yield* job.tails?.finish ?? Effect.void;
      const stopFailed = (cause: unknown) =>
        new Abort({ reason: installReasons.stop, cause });
      yield* docker
        .stop(job.name, STOP_TIMEOUT_SEC)
        .pipe(
          Effect.andThen(docker.remove(job.name)),
          Effect.mapError(stopFailed),
        );
      yield* removeVolumes(job.overlays).pipe(
        withServices,
        Effect.mapError(stopFailed),
      );
      const { upper, lower } = job.overlays.apps;
      const promoteFailed = (cause: unknown) =>
        new Abort({ reason: installReasons.promote, cause });
      const plan = yield* Effect.try({
        try: () => planPromotion(upper, lower),
        catch: promoteFailed,
      });
      if (
        !plan.moves.some((move) => move.appId === job.appId) &&
        !plan.existing.includes(job.appId)
      )
        return yield* promoteFailed(
          `app ${job.appId} is not unpacked in the install layer`,
        );
      yield* Effect.try({
        try: () => applyPromotion(plan, lower),
        catch: promoteFailed,
      });
      // Первая сессия игрока — уже с шаблоном (без `sync()` Proton в ней).
      const prefixTemplate = yield* templates.ensure(job.appId).pipe(
        Effect.timeoutOrElse({
          duration: TEMPLATE_INSTALL_WAIT,
          orElse: () => Effect.succeed("pending" as const),
        }),
      );
      yield* Effect.logInfo("Install finished", {
        jobId: job.jobId,
        appId: job.appId,
        promoted: plan.moves.map((move) => move.appId),
        alreadyInLibrary: plan.existing,
        sizeBytes,
        buildId,
        profileSaved: Result.isSuccess(saved),
        prefixTemplate,
      });
      // Установщик свободен до отчёта: оркестратор может сразу прислать следующую.
      release(job);
      yield* emit({
        _tag: "InstallFinished",
        jobId: job.jobId,
        sizeBytes,
        buildId,
      });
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
      const removed = yield* docker.remove(job.name).pipe(
        Effect.as(true),
        Effect.catchTag("DockerError", (error) =>
          Effect.logError("Removing installer container failed", {
            jobId: job.jobId,
            error: error.message,
          }).pipe(Effect.as(false)),
        ),
      );
      // Контейнер не удалён — его тома смонтированы: слои не трогаем (уберёт старт агента).
      if (removed) yield* cleanupLogged(job.overlays);
      release(job);
      yield* failed(job.jobId, abort.reason);
    });

  const lifecycle = (job: Job) =>
    Effect.gen(function* () {
      const outcome = yield* Effect.raceFirst(
        download(job).pipe(
          Effect.map((manifest) => ({ cancelled: false as const, manifest })),
        ),
        Deferred.await(job.cancelRequested).pipe(
          Effect.as({ cancelled: true as const }),
        ),
      );
      if (outcome.cancelled)
        return yield* new Abort({ reason: installReasons.cancelled });
      yield* finish(job, outcome.manifest);
    }).pipe(
      Effect.catchTag("InstallAbort", (abort) => fail(job, abort)),
      // Ошибка в коде (дефект) — тоже сбой задачи: контейнер и слои убрать,
      // оркестратору — `InstallFailed`, установщик свободен.
      Effect.catchDefect((defect) =>
        fail(
          job,
          new Abort({ reason: installReasons.unexpected, cause: defect }),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          release(job);
        }),
      ),
      // Подстраховка на любой исход `lifecycle` (в т. ч. прямое прерывание
      // этого fiber — например, при завершении агента): скоуп установки
      // закрывается всегда, fiber хвостов, форкнутые в нём, не остаются
      // висеть, даже если `fail`/`finish` выше по какой-то причине не
      // позвали `job.tails.finish` сами (Issue #2).
      Effect.ensuring(Scope.close(job.scope, Exit.void)),
    );

  const install = (command: InstallGame) =>
    Effect.gen(function* () {
      if (
        !isValidId(command.jobId) ||
        !isValidId(command.userId) ||
        !Number.isSafeInteger(command.appId) ||
        command.appId <= 0
      ) {
        // Docker не трогаем: значения уходят в имена, тома и пути.
        yield* Effect.logError("Rejected invalid InstallGame", {
          jobId: command.jobId,
          appId: command.appId,
        });
        return yield* failed(command.jobId, installReasons.invalidCommand);
      }
      if (state.current !== undefined) {
        if (state.current.jobId === command.jobId)
          return yield* Effect.logInfo("InstallGame for the running job", {
            jobId: command.jobId,
          });
        yield* Effect.logWarning("Installer busy", {
          jobId: command.jobId,
          running: state.current.jobId,
        });
        return yield* failed(command.jobId, installReasons.busy);
      }
      if (command.egs !== undefined) return yield* egs.start(command, command.egs);
      // Игра качается в INSTALL_SCRATCH_DIR (та же ФС, что библиотека), клиент
      // Steam установщика пишет в SCRATCH_DIR: запас нужен на обеих ФС.
      const scratchRoot = Option.getOrElse(config.installScratchDir, () => "");
      for (const dir of [scratchRoot, config.scratchDir])
        if (!(yield* hasFreeSpace(freeSpace, dir, config.minFreeGb)))
          return yield* failed(command.jobId, installReasons.noSpace);
      const job: Job = {
        jobId: command.jobId,
        appId: command.appId,
        userId: command.userId,
        profile: command.profile,
        steamLogin: command.steamLogin,
        steamLoginTimeoutSeconds: command.steamLoginTimeoutSeconds,
        steamLoginResetAt: command.steamLoginResetAt,
        name: installContainerName(command.jobId),
        overlays: installLayers(config, command.jobId),
        cancelRequested: yield* Deferred.make<void>(),
        phase: "downloading",
        seeded: false,
        seedPutAt: undefined,
        loginResetAt: undefined,
        tails: undefined,
        scope: yield* Scope.make(),
      };
      state.current = job;
      yield* Effect.logInfo("InstallGame accepted", {
        jobId: job.jobId,
        appId: job.appId,
        profileVersion: job.profile?.version ?? null,
      });
      yield* Effect.forkIn(lifecycle(job), scope);
    });

  const cancel = (jobId: string) =>
    Effect.gen(function* () {
      if (!isValidId(jobId))
        return yield* Effect.logError(
          "Ignored CancelInstall with an invalid jobId",
          { jobId },
        );
      if (state.current?.jobId === jobId) {
        if (state.current.phase === "finishing")
          return yield* Effect.logInfo(
            "CancelInstall after the download finished: completing",
            { jobId },
          );
        yield* Deferred.succeed(state.current.cancelRequested, undefined);
        return;
      }
      // Неизвестная задача (уже закончилась или не начиналась): оркестратору
      // нужен итог — установки здесь нет.
      yield* failed(jobId, installReasons.cancelled);
    });

  /**
   * Установки прошлого запуска агента не продолжаются: контейнеры `cg.install`,
   * их тома и каталоги `<INSTALL_SCRATCH_DIR>/<jobId>` (apps) и
   * `<SCRATCH_DIR>/.install/<jobId>` (клиент) удаляются (оркестратор пометит
   * задачи failed по `installs`). Каталоги сессий `<SCRATCH_DIR>/<id>` не
   * читаются и не трогаются.
   *
   * EGS (`egsScratchDir`, `<INSTALL_SCRATCH_DIR>/egs-<jobId>`) отдельного
   * кода здесь не требует: `egs-<jobId>` проходит `isValidId` (дефис
   * разрешён), попадает в `ids` тем же циклом `readdirSync` по
   * `installScratchDir`, и `cleanupLogged(installLayers(config, id))` ниже
   * для такого `id` лишь удаляет несуществующие overlay-тома (404 —
   * допустимо) и каталог `<root>/egs-<jobId>` от root — тот самый scratch
   * EGS. Контейнеры-установщики EGS (если остались) убираются общим циклом
   * по метке `cg.install` выше — её значение у EGS то же, что и у Steam:
   * голый `jobId`, без префикса `egs-` (он есть только у имени каталога
   * scratch, не у метки).
   */
  const reconcile = Effect.gen(function* () {
    const ids = new Set<string>();
    for (const container of yield* docker.listByLabel(INSTALL_LABEL)) {
      yield* Effect.logInfo("Removing leftover installer container", {
        name: container.name,
      });
      yield* docker.remove(container.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing leftover installer failed", {
            name: container.name,
            error: error.message,
          }),
        ),
      );
      const id = container.labels[INSTALL_LABEL] ?? "";
      if (isValidId(id)) ids.add(id);
    }
    for (const volume of yield* docker.listVolumes(INSTALL_LABEL)) {
      const id = volume.labels[INSTALL_LABEL] ?? "";
      if (isValidId(id)) ids.add(id);
    }
    const roots = [
      Option.getOrElse(config.installScratchDir, () => ""),
      join(config.scratchDir, INSTALL_CLIENT_DIR),
    ];
    for (const root of roots) {
      const dirs = yield* Effect.try(() =>
        readdirSync(root, { withFileTypes: true }),
      ).pipe(
        Effect.catch((error) =>
          (isMissing(error)
            ? Effect.void
            : Effect.logWarning("Reading an install scratch dir failed", {
                dir: root,
                error: String(error),
              })
          ).pipe(Effect.as([])),
        ),
      );
      for (const dir of dirs)
        if (dir.isDirectory() && isValidId(dir.name)) ids.add(dir.name);
    }
    for (const id of ids) {
      yield* Effect.logInfo("Removing leftover install layers", { jobId: id });
      const overlays = installLayers(config, id);
      // Агент мог упасть посреди старта: тома держит помощник hold (иначе 409).
      yield* docker.remove(holdName(overlays)).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing helper container failed", {
            name: holdName(overlays),
            error: error.message,
          }),
        ),
      );
      yield* cleanupLogged(overlays);
    }
  });

  /** Удаления игр и очистка корзины — по одному (общие корзина и помощник). */
  const removals = yield* Semaphore.make(1);
  /**
   * `appId`, для которых уже идёт `removeGame` (ждут семафор `removals` или
   * выполняются): повторная `DeleteGame` для того же приложения (оркестратор
   * повторяет недоставленную команду после переподключения) не запускает
   * второе удаление — результат первого отвечает и на неё.
   */
  const pendingDeletes = new Set<number>();
  const deleteFailed = (appId: number, reason: string) =>
    emit({ _tag: "GameDeleteFailed", appId, reason });

  /**
   * Манифест и каталоги игры (включая шаблон префикса `compatdata/<appId>`,
   * см. `GameRemoval.planRemoval`) — `rename` в корзину (игра сразу пропадает
   * из библиотеки), затем корзина очищается. Установка той же игры — отказ:
   * её перенос в библиотеку столкнулся бы с удалением; живой контейнер с
   * `cg.app=<appId>` (сессия или установщик) — тоже отказ (защита от гонки
   * с устаревшей проверкой api/оркестратора); сборка шаблона префикса для
   * этой игры (`PrefixTemplates.building`) — тоже отказ, до переноса в
   * корзину.
   *
   * Оркестратор по `GameDeleted` убирает игру, по `GameDeleteFailed` считает
   * её установленной — поэтому итог отражает, видит ли Steam игру: перенос
   * удался — `GameDeleted`, даже если корзину очистить не вышло (только
   * предупреждение: её дочистит следующее удаление или старт агента); перенос
   * сорвался и откатился — `GameDeleteFailed`; откат тоже не удался (манифеста
   * в `steamapps` уже нет) — `GameDeleted` с ошибкой в логе.
   */
  const removeGame = (appId: number) =>
    Effect.gen(function* () {
      if (state.current?.appId === appId) {
        yield* Effect.logWarning("DeleteGame while the app is installing", {
          appId,
          jobId: state.current.jobId,
        });
        return yield* deleteFailed(appId, deleteReasons.installing);
      }
      let plan = yield* Effect.try({
        try: () => planRemoval(join(config.libraryDir, "steamapps"), appId),
        catch: removalError,
      });
      if (plan === undefined) {
        const egsGame = findEgsGame(config, appId);
        if (Option.isSome(egsGame))
          plan = yield* Effect.try({
            try: () =>
              planEgsRemoval(
                join(config.libraryDir, "steamapps"),
                appId,
                egsGame.value.dir,
              ),
            catch: removalError,
          });
      }
      if (plan === undefined) {
        yield* Effect.logInfo("DeleteGame: app is not in the library", {
          appId,
        });
        return yield* emit({ _tag: "GameDeleted", appId });
      }
      // Защита от гонки с оркестратором (его сессия/задача может быть
      // устаревшими данными в БД): живой контейнер с меткой `cg.app` — игра
      // ещё запущена (сессия или сам установщик), как и проверяет
      // `PrefixTemplate.ts` перед переносом шаблона префикса.
      const running = yield* docker
        .listByLabel("cg.app")
        .pipe(Effect.mapError(removalError));
      if (
        running.some(
          (container) => container.labels["cg.app"] === String(appId),
        )
      ) {
        yield* Effect.logWarning(
          "DeleteGame while a container for the app is running",
          { appId },
        );
        return yield* deleteFailed(appId, deleteReasons.running);
      }
      // Сборка шаблона префикса (`PrefixTemplate.ts`) пишет в
      // `compatdata/<appId>` до самого переноса — убирать его в это время
      // нельзя (собьёт сборку или унесёт в корзину то, что Proton ещё пишет).
      if (templates.building(appId)) {
        yield* Effect.logWarning(
          "DeleteGame while the prefix template is building",
          { appId },
        );
        return yield* deleteFailed(appId, deleteReasons.templateBuilding);
      }
      const stamp = String(yield* Clock.currentTimeMillis);
      const moved = yield* Effect.try({
        try: () => moveToTrash(plan, config.libraryDir, stamp),
        catch: (error) =>
          error instanceof TrashMoveError ? error : removalError(error),
      });
      yield* Effect.logInfo("Game moved to trash", { appId, moved });
      // Манифест уже в корзине — по контракту (`GameDeleted`/`GameDeleteFailed`
      // отражают, видит ли Steam игру) это GameDeleted при любом исходе
      // очистки корзины, включая дефект (не только ожидаемую
      // `GameRemovalError`): дочистит следующее удаление или старт агента.
      yield* clearTrash.pipe(
        Effect.catchTag("GameRemovalError", (error) =>
          Effect.logWarning("Emptying the library trash failed", {
            appId,
            error: error.message,
          }),
        ),
        Effect.catchDefect((defect) =>
          Effect.logWarning("Emptying the library trash failed", {
            appId,
            defect: String(defect),
          }),
        ),
      );
      yield* Effect.logInfo("Game deleted", { appId });
      yield* emit({ _tag: "GameDeleted", appId });
    }).pipe(
      Effect.catchTag("TrashMoveError", (error) =>
        error.restored
          ? Effect.logError("DeleteGame failed, game restored", {
              appId,
              error: error.message,
            }).pipe(Effect.andThen(deleteFailed(appId, error.message)))
          : Effect.logError(
              "DeleteGame failed and could not be rolled back; the manifest stays in the trash",
              { appId, error: error.message },
            ).pipe(Effect.andThen(emit({ _tag: "GameDeleted", appId }))),
      ),
      Effect.catchTag("GameRemovalError", (error) =>
        Effect.logError("DeleteGame failed", {
          appId,
          error: error.message,
        }).pipe(Effect.andThen(deleteFailed(appId, error.message))),
      ),
      Effect.catchDefect((defect) =>
        Effect.logError("DeleteGame failed", { appId, defect }).pipe(
          Effect.andThen(deleteFailed(appId, String(defect))),
        ),
      ),
      removals.withPermit,
    );

  const deleteGame = (appId: number) =>
    Effect.gen(function* () {
      if (!Number.isSafeInteger(appId) || appId <= 0) {
        // Значение уходит в путь манифеста.
        yield* Effect.logError("Rejected invalid DeleteGame", { appId });
        return yield* deleteFailed(appId, deleteReasons.invalidCommand);
      }
      if (pendingDeletes.has(appId)) {
        yield* Effect.logInfo("DeleteGame dropped: already removing", {
          appId,
        });
        return;
      }
      pendingDeletes.add(appId);
      yield* Effect.logInfo("DeleteGame accepted", { appId });
      yield* Effect.forkIn(
        removeGame(appId).pipe(
          Effect.ensuring(Effect.sync(() => void pendingDeletes.delete(appId))),
        ),
        scope,
      );
    });

  yield* reconcile;
  // Корзина прошлого запуска (агент упал посреди очистки) — в фоне: удаление
  // десятков ГБ не должно задерживать подключение агента.
  yield* Effect.forkIn(
    clearTrash.pipe(
      Effect.catchTag("GameRemovalError", (error) =>
        Effect.logWarning("Emptying the library trash failed", {
          error: error.message,
        }),
      ),
      removals.withPermit,
    ),
    scope,
  );

  return {
    install,
    cancel,
    deleteGame,
    running: () => (state.current === undefined ? [] : [state.current.jobId]),
    reports,
  } satisfies InstallerShape;
});

/**
 * Агент без роли gamestore: установок и удалений не ведёт, команды — защитный
 * отказ.
 */
const disabled = Effect.gen(function* () {
  const reports = yield* Queue.unbounded<AgentReport>();
  return {
    install: (command) =>
      Effect.logWarning("InstallGame on an agent without role gamestore", {
        jobId: command.jobId,
      }).pipe(
        Effect.andThen(
          Queue.offer(reports, {
            _tag: "InstallFailed",
            jobId: command.jobId,
            reason: installReasons.notGamestore,
          }),
        ),
        Effect.asVoid,
      ),
    cancel: (jobId) =>
      Effect.logWarning("CancelInstall on an agent without role gamestore", {
        jobId,
      }),
    deleteGame: (appId) =>
      Effect.logWarning("DeleteGame on an agent without role gamestore", {
        appId,
      }).pipe(
        Effect.andThen(
          Queue.offer(reports, {
            _tag: "GameDeleteFailed",
            appId,
            reason: deleteReasons.notGamestore,
          }),
        ),
        Effect.asVoid,
      ),
    running: () => [],
    reports,
  } satisfies InstallerShape;
});

export class Installer extends Context.Service<Installer, InstallerShape>()(
  "@cg/agent/Installer",
) {
  /**
   * С ролью gamestore — убирает установки прошлого запуска (Docker недоступен —
   * ошибка слоя) и принимает команды; без неё — только отказывает.
   */
  static readonly layer: Layer.Layer<Installer, DockerError, Services> =
    Layer.effect(
      Installer,
      Effect.gen(function* () {
        const config = yield* AgentConfig;
        return config.roles.includes("gamestore")
          ? yield* make
          : yield* disabled;
      }),
    );
}
