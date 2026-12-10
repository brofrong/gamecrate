// Конвейер установки Steam: контейнер образа сессии в режиме установки
// (`CG_MODE=install`: `steam -silent` без запуска игры) с профилем
// пользователя и overlay-слоями поверх клиента Steam и библиотеки; в
// `steamapps` до старта кладётся заготовка манифеста со `StateFlags 1026` —
// Steam сам ставит игру (и её зависимости) в upper. Прогресс — из манифеста
// (`exec cat`: агент не читает upper смонтированного overlay изнутри
// контейнера) и размера каталога `downloading` upper-слоя (его агент читает
// прямо на хосте). Готово → профиль сохраняется, контейнер и тома удаляются,
// новые приложения переносятся `rename` из upper в библиотеку.
import { join } from "node:path";
import type { AgentReport, ProfileRef, SteamLoginSeed } from "@cg/rpc";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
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
import { type FreeSpaceShape, hasFreeSpace } from "../DiskSpace";
import { startTails, STEAM_LOG_FILES, type TailHandle } from "../logs/tails";
import {
  holdVolumes,
  installLayers,
  type Overlays,
  prepare,
  removeScratch,
  removeVolumes,
  STEAMAPPS_DIR,
} from "../Overlay";
import { singleFileTar } from "../profile/codec";
import { restoreProfile, saveProfile } from "../profile/HomeProfile";
import { sessionPassword } from "../SessionSupervisor";
import {
  awaitSteamLogon,
  CONNECTION_LOG,
  connectionLogTail,
} from "../steam/connectionLog";
import { clearSteamLogin, seedSteamLogin } from "../steam/seedContainer";
import { parseAppManifest } from "../steam/vdf";
import {
  Abort,
  count,
  INSTALL_POLL,
  INSTALL_PROGRESS_LOG_EVERY,
  type InstallGame,
  type InstallJob,
  type InstallState,
  installReasons,
  STALL_TIMEOUT,
} from "./common";
import {
  applyPromotion,
  type DownloadingBytesShape,
  planPromotion,
} from "./disk";
import { abortWith, type Pipeline, type WithServices } from "./pipeline";
import {
  componentProgress,
  installContainerName,
  installSpec,
  manifestName,
  manifestPath,
  stubManifest,
} from "./steamSpec";

/**
 * Каталог частично скачанных файлов целевого приложения в upper apps-слоя
 * (внутри `steamapps`, рядом с `common`): `<apps upper>/downloading/<appId>`.
 * Второй, более плавный источник процента вместе с манифестом.
 */
const downloadingDir = (job: Job) =>
  join(job.overlays.apps.upper, "downloading", String(job.appId));

export interface Job extends InstallJob {
  readonly userId: string;
  readonly profile: ProfileRef | null;
  /** Вход для посева; `null` — оркестратор его не завёл. */
  readonly steamLogin: SteamLoginSeed | null;
  /** Сколько ждать признак входа после старта клиента. */
  readonly steamLoginTimeoutSeconds: number;
  /**
   * Момент сброса входа Steam админом (`steamLoginResetAt` команды);
   * `undefined` — сброса не было, агент его дом не трогает.
   */
  readonly steamLoginResetAt: string | undefined;
  readonly overlays: Overlays;
  /** Вход вписан в этот запуск (для `ProfileCommit.steamLoginSeeded` и предупреждения). */
  seeded: boolean;
  /** Метка вписанного входа (`SteamLoginSeed.putAt`, для `ProfileCommit.steamLoginPutAt`). */
  seedPutAt: string | undefined;
  /**
   * Момент сброса входа Steam, эхом которого агент стёр вход перед стартом
   * (для `ProfileCommit.steamLoginResetAt`); `undefined` — стирания в этом
   * запуске не было.
   */
  loginResetAt: string | undefined;
  /** Хвосты журналов Steam контейнера; `undefined` — ещё не начаты. */
  tails: TailHandle | undefined;
  /**
   * Свой скоуп на эту установку (не общий сервисный `scope`): форкнутые в
   * нём fiber хвостов (`startTails`) закрываются вместе с установкой на
   * любом исходе — успех, ошибка, отмена, завершение агента, — а не только
   * когда сервис `Installer` целиком останавливается.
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
   * Процент: манифест обновляется редко и скачками — вместе с
   * ним берём размер `downloadingDir` (растёт плавнее) и отдаём максимум из
   * двух, не меньше уже отданного в этой задаче (временная гонка — файлы ещё
   * не переехали в манифест/общую библиотеку — не должна дёргать полоску
   * назад). Ограничение `BytesToDownload` — последним шагом, после «не
   * меньше»: Steam может пересчитать сам `BytesToDownload` меньше прежнего, и
   * тогда отчёт должен упасть вместе с ним, а не вылезти за 100%.
   * `BytesToDownload` пока неизвестен или 0 — прямое значение манифеста.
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
   * старт → ждём вход Steam → загрузка. Этапы для экрана загрузки:
   * `preparing` сразу, `login` перед ожиданием входа, `downloading` —
   * как только Steam вошёл.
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
              Effect.mapError(abortWith(installReasons.profileRestore)),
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
      yield* enterFinishing(job);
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
      yield* stopAndRemove(job.name);
      yield* removeVolumes(job.overlays).pipe(
        withServices,
        Effect.mapError(abortWith(installReasons.stop)),
      );
      const { upper, lower } = job.overlays.apps;
      const promoteFailed = abortWith(installReasons.promote);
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
      const prefixTemplate = yield* ensureTemplate(job.appId);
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
      // Подстраховка на любой исход, в том числе прямое прерывание этого
      // fiber при завершении агента: скоуп установки закрывается всегда, и
      // fiber хвостов не остаются висеть, даже если `fail`/`finish` не
      // позвали `job.tails.finish` сами.
      Effect.ensuring(Scope.close(job.scope, Exit.void)),
    );

  /** Принять `InstallGame` без `egs`: проверка места, задача, фоновая установка. */
  const start = (command: InstallGame) =>
    Effect.gen(function* () {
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
