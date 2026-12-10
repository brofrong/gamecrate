// Запуск сессии: проверка команды, регистрация, создание контейнера и жизнь
// сессии от готовности стрима до остановки.
import type { EgsLaunch, ProfileRef, SteamLoginSeed } from "@cg/rpc";
import {
  Deferred,
  Effect,
  Exit,
  Option,
  Redacted,
  Scope,
  Semaphore,
} from "effect";
import { AgentConfig } from "../config";
import { hasFreeSpace } from "../DiskSpace";
import { type ContainerSpec, DockerClient, isGone } from "../DockerClient";
import { egsGameDir, putExchangeCode } from "../egs/EgsGames";
import { isValidId } from "../ids";
import { LogSink } from "../logs/LogSink";
import { startTails, STEAM_LOG_FILES } from "../logs/tails";
import { holdVolumes, prepare, sessionLayers } from "../Overlay";
import { restoreProfile } from "../profile/HomeProfile";
import { initialDialogState } from "../stageOutput";
import { CONNECTION_LOG } from "../steam/connectionLog";
import {
  clearSteamLogin,
  disableShaderPreCaching,
  seedSteamLogin,
  setLaunchOptions,
} from "../steam/seedContainer";
import { SHARED_KEYBOARD_LABEL, streamMasterToken } from "../StreamAccess";
import type { Checks } from "./checks";
import type { Cleanup } from "./cleanup";
import { isEgs, isOwn } from "./commands";
import { failReasons } from "./constants";
import type { SupervisorBase } from "./deps";
import { formatOwnGame } from "./labels";
import { Abort, type Session, type StartSession } from "./session";
import {
  containerName,
  isDirectory,
  ownGameSource,
  sessionPassword,
  sessionSpec,
  streamUrlFor,
} from "./specs";
import type { StreamAccess } from "./streamAccess";
import type { Watchers } from "./watchers";

export const makeLaunch = ({
  config,
  docker,
  freeSpace,
  scope,
  withServices,
  sessions,
  emit,
  waitReady,
  postOwnerTable,
  repostAccess,
  watchGame,
  watchStage,
  watchSeededLogin,
  reportStage,
  finish,
  fail,
}: Pick<
  SupervisorBase,
  | "config"
  | "docker"
  | "freeSpace"
  | "scope"
  | "withServices"
  | "sessions"
  | "emit"
> &
  Pick<Checks, "waitReady"> &
  Pick<StreamAccess, "postOwnerTable" | "repostAccess"> &
  Pick<
    Watchers,
    "watchGame" | "watchStage" | "watchSeededLogin" | "reportStage"
  > &
  Pick<Cleanup, "finish" | "fail">) => {
  /** Бежит до конца `effect` или до `StopSession`, что раньше. */
  const untilStop = <A, E, R>(
    session: Session,
    effect: Effect.Effect<A, E, R>,
  ) =>
    Effect.raceFirst(
      effect.pipe(Effect.map((value) => ({ stopped: false as const, value }))),
      Deferred.await(session.stopRequested).pipe(
        Effect.as({ stopped: true as const }),
      ),
    );

  /**
   * Шаги Steam в созданном контейнере (до старта): стирание входа → посев →
   * обёртка в параметрах запуска → смещение журнала подключения. У своей игры
   * их нет.
   */
  const prepareSteam = (
    session: Session,
    steamLogin: SteamLoginSeed | null,
    steamLoginResetAt: string | undefined,
  ) =>
    Effect.gen(function* () {
      if (steamLoginResetAt !== undefined) {
        yield* clearSteamLogin({ container: session.name }).pipe(
          withServices,
          Effect.mapError(
            (cause) => new Abort({ reason: failReasons.profileRestore, cause }),
          ),
        );
        session.loginResetAt = steamLoginResetAt;
      }
      if (steamLogin !== null) {
        yield* seedSteamLogin({
          container: session.name,
          seed: steamLogin,
        }).pipe(
          withServices,
          Effect.mapError(
            (cause) => new Abort({ reason: failReasons.profileRestore, cause }),
          ),
        );
        session.seeded = true;
        session.seedPutAt = steamLogin.putAt;
      }
      // Выключает предкомпиляцию шейдеров Vulkan Steam (блокирующее окно
      // «Processing Vulkan shaders … Skip» при старте игры) — в каждой
      // Steam-сессии, независимо от посева входа; не вышло — только
      // предупреждение, окно может появиться.
      yield* disableShaderPreCaching({ container: session.name }).pipe(
        withServices,
        Effect.catchTag("SeedError", (error) =>
          Effect.logWarning("Disabling Steam shader pre-caching failed", {
            sessionId: session.sessionId,
            error: error.message,
          }),
        ),
      );
      // Обёртка `cg-game-exit` в параметрах запуска игры (§4.2); не вышло —
      // игра идёт без неё, её конец будет `unknown`.
      yield* setLaunchOptions({
        container: session.name,
        appId: session.appId,
      }).pipe(
        withServices,
        Effect.catchTag("SeedError", (error) =>
          Effect.logWarning("Setting the game launch options failed", {
            sessionId: session.sessionId,
            error: error.message,
          }),
        ),
      );
      // Журнал дописывается и в шаблоне клиента уже есть строки: ответ на
      // посев — только после этого смещения. Не узнали — сессия идёт без
      // наблюдения за посевом.
      if (session.seeded)
        session.loginLogOffset = yield* docker
          .archiveSize(session.name, CONNECTION_LOG)
          .pipe(
            Effect.catchTag("DockerError", (error) =>
              isGone(error)
                ? Effect.succeed(0)
                : Effect.logWarning(
                    "Reading the Steam connection log size failed",
                    {
                      sessionId: session.sessionId,
                      error: error.message,
                    },
                  ).pipe(Effect.as(undefined)),
            ),
          );
    });

  /**
   * Новый контейнер: слои → create → код обмена EGS (только у EGS-игры,
   * секрет кладётся файлом, не в env/метки) → профиль → шаги Steam
   * (`prepareSteam`, только у Steam-игры) → start.
   */
  const launch = (
    session: Session,
    spec: ContainerSpec,
    profile: ProfileRef | null,
    steamLogin: SteamLoginSeed | null,
    steamLoginResetAt: string | undefined,
    egs: EgsLaunch | undefined,
    password: string,
    masterToken: string | undefined,
    access: Session["access"],
  ) =>
    Effect.gen(function* () {
      const dockerStart = (cause: unknown) =>
        new Abort({ reason: failReasons.dockerStart, cause });
      yield* reportStage(session, "computer");
      yield* prepare(session.overlays).pipe(
        withServices,
        Effect.mapError(dockerStart),
      );
      yield* docker.create(spec).pipe(Effect.mapError(dockerStart));
      session.created = true;
      // Метка общей клавиатуры (задача 1) лежит на образе, не на спеке
      // контейнера, которую строит сам агент — читаем её один раз здесь,
      // сразу после создания контейнера. Сбой inspect не валит сессию:
      // просто считаем клавиатуру не общей, как у старого образа.
      const inspected = yield* docker.inspect(session.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Reading shared-keyboard label failed", {
            sessionId: session.sessionId,
            error: error.message,
          }).pipe(Effect.as(undefined)),
        ),
      );
      session.sharedKeyboard = inspected?.labels[SHARED_KEYBOARD_LABEL] === "1";
      // Код обмена EGS, профиль, посев входа и старт — по одному монтированию
      // volatile-слоёв: любой putArchive в незапущенный контейнер вне holdVolumes
      // сам смонтирует и размонтирует слои, и docker start упадёт с EINVAL.
      const from = yield* Effect.scoped(
        Effect.gen(function* () {
          // withServices заменил бы весь контекст вместе со Scope.
          yield* holdVolumes(session.overlays).pipe(
            Effect.provideService(AgentConfig, config),
            Effect.provideService(DockerClient, docker),
            Effect.mapError(dockerStart),
          );
          if (egs !== undefined)
            yield* putExchangeCode(docker, session.name, egs.exchangeCode).pipe(
              Effect.mapError(dockerStart),
            );
          const from = yield* restoreProfile({
            container: session.name,
            userId: session.userId,
            profile,
          }).pipe(
            withServices,
            Effect.mapError(
              (cause) =>
                new Abort({
                  reason:
                    cause.stage === "size"
                      ? failReasons.profileTooLarge
                      : failReasons.profileRestore,
                  cause,
                }),
            ),
          );
          if (!isOwn(session) && !isEgs(session))
            yield* prepareSteam(session, steamLogin, steamLoginResetAt);
          yield* docker.start(session.name).pipe(Effect.mapError(dockerStart));
          // Своя игра и EGS-игра: этап остаётся `computer`, пока нет обёртки
          // игры (`cg-session-stage --own`/`--egs`).
          if (!isOwn(session) && !isEgs(session))
            yield* reportStage(session, "steam");
          return from;
        }),
      );
      yield* Effect.logInfo("Session container started", {
        sessionId: session.sessionId,
        slot: session.slot,
        profile: from,
        steamLoginSeeded: session.seeded,
        steamLoginCleared: session.loginResetAt !== undefined,
      });
      // Пароль контейнера — секрет: маскируется в отданных строках, пока
      // сервис есть. До `startTails` (итоговое ревью, Important I3) — иначе
      // первые строки хвоста (контейнер уже стартовал со своим `PASSWD` в
      // env, что-то могло успеть попасть в stdout до того, как секрет
      // зарегистрирован) уходят немаскированными.
      const sink = yield* Effect.serviceOption(LogSink);
      if (Option.isSome(sink)) sink.value.addSecret(password);
      session.password = password;
      // Главный ключ Selkies и токен владельца (если оркестратор прислал
      // `streamToken`) — секреты той же жизни, что и пароль выше (задача 4).
      if (masterToken !== undefined) {
        if (Option.isSome(sink)) sink.value.addSecret(masterToken);
        session.masterToken = masterToken;
      }
      if (access !== undefined) {
        if (Option.isSome(sink))
          for (const entry of access.tokens)
            sink.value.addSecret(Redacted.value(entry.token));
        session.access = access;
      }
      session.tails = yield* startTails({
        container: session.name,
        overlays: session.overlays,
        files: STEAM_LOG_FILES.session,
        meta: { sessionId: session.sessionId },
        fromNow: false,
      }).pipe(
        Effect.provideService(DockerClient, docker),
        Effect.provideService(Scope.Scope, session.scope),
      );
    });

  /** Жизнь сессии: [создание] → готовность Selkies → игра → остановка. */
  const lifecycle = (
    session: Session,
    launchWith:
      | {
          readonly spec: ContainerSpec;
          readonly profile: ProfileRef | null;
          readonly steamLogin: SteamLoginSeed | null;
          readonly steamLoginResetAt: string | undefined;
          readonly egs: EgsLaunch | undefined;
          readonly password: string;
          readonly masterToken: string | undefined;
          readonly access: Session["access"];
        }
      | undefined,
  ) =>
    Effect.gen(function* () {
      if (launchWith !== undefined)
        yield* launch(
          session,
          launchWith.spec,
          launchWith.profile,
          launchWith.steamLogin,
          launchWith.steamLoginResetAt,
          launchWith.egs,
          launchWith.password,
          launchWith.masterToken,
          launchWith.access,
        );
      // Опрос этапов и наблюдение за посеянным входом идут параллельно
      // готовности и игре; scope закрывается (fiber прерван) до finish/fail —
      // после Stopped/Failed этапов нет. Опрос этапов — в гонке с готовностью и
      // игрой: его `Abort` (образ без своих игр) обрывает сессию, а обычный
      // конец опроса (`visible`, скрипта нет) — нет.
      yield* Effect.scoped(
        Effect.gen(function* () {
          // Остановка уже запрошена (подхвачен по StopSession) — без StreamReady.
          if (yield* Deferred.isDone(session.stopRequested)) return;
          if (session.loginLogOffset !== undefined)
            yield* Effect.forkScoped(
              watchSeededLogin(session, session.loginLogOffset),
            );
          yield* Effect.raceFirst(
            Effect.gen(function* () {
              const ready = yield* untilStop(session, waitReady(session));
              if (ready.stopped) return;
              const posted = yield* untilStop(session, postOwnerTable(session));
              if (posted.stopped) return;
              session.phase = "ready";
              yield* emit({
                _tag: "StreamReady",
                sessionId: session.sessionId,
                streamUrl: session.streamUrl,
                protected: session.masterToken !== undefined,
                sharedKeyboard: session.sharedKeyboard,
              });
              // Повтор таблицы токенов — только у защищённой сессии, и в
              // scope самой сессии: fiber остановится вместе с ней (задача 5).
              if (session.masterToken !== undefined)
                yield* Effect.forkIn(repostAccess(session), session.scope);
              yield* untilStop(session, watchGame(session));
            }),
            watchStage(session).pipe(Effect.andThen(Effect.never)),
          );
        }),
      );
      yield* finish(session);
    }).pipe(
      Effect.catchTag("Abort", (abort) => fail(session, abort)),
      // Подстраховка на случай прерывания самого fiber lifecycle снаружи,
      // минуя finish/fail/settle: скоуп сессии (и форкнутые в него хвосты)
      // всё равно закроется (ревью Task 6, Issue #2). `Scope.close` на уже
      // закрытом скоупе безопасен (повторный вызов — no-op).
      Effect.ensuring(Scope.close(session.scope, Exit.void)),
    );

  const register = (
    fields: Pick<
      Session,
      "sessionId" | "userId" | "baseVersion" | "appId" | "slot" | "name"
    > &
      Partial<
        Pick<
          Session,
          | "ownGame"
          | "egs"
          | "created"
          | "phase"
          | "gameRunning"
          | "cloudBaseline"
        >
      >,
  ) =>
    Effect.gen(function* () {
      const session: Session = {
        ...fields,
        ownGame: fields.ownGame,
        egs: fields.egs,
        overlays: sessionLayers(config, fields.sessionId),
        streamUrl: streamUrlFor(fields.sessionId),
        created: fields.created ?? false,
        phase: fields.phase ?? "starting",
        seeded: false,
        seedPutAt: undefined,
        loginLogOffset: undefined,
        loginResetAt: undefined,
        gameRunning: fields.gameRunning ?? false,
        stage: undefined,
        dialog: initialDialogState,
        cloudBaseline: fields.cloudBaseline,
        metrics: undefined,
        stopRequested: yield* Deferred.make<void>(),
        tails: undefined,
        password: undefined,
        masterToken: undefined,
        access: undefined,
        // Перезаписывается на `launch`/`adoptRunning` после реального inspect
        // контейнера — до этого метки не знаем, считаем клавиатуру не общей.
        sharedKeyboard: false,
        scope: yield* Scope.make(),
        accessLock: yield* Semaphore.make(1),
      };
      sessions.set(session.sessionId, session);
      return session;
    });

  /** Почему команду запуска нельзя исполнять (`undefined` — можно). */
  const invalidStart = (command: StartSession) => {
    if (!isValidId(command.sessionId)) return "sessionId";
    if (!isValidId(command.userId)) return "userId";
    if (command.slot < 0 || command.slot >= config.slots) return "slot";
    if (command.udpPort !== config.udpPortBase + command.slot) return "udpPort";
    if (command.egs !== undefined && !isValidId(command.egs.appName))
      return "egs.appName";
    return undefined;
  };

  const start = (command: StartSession) =>
    Effect.gen(function* () {
      const invalid = invalidStart(command);
      if (invalid !== undefined) {
        // Docker не трогаем: значения уходят в имена, тома и пути API.
        yield* Effect.logError("Rejected invalid StartSession", {
          sessionId: command.sessionId,
          field: invalid,
          slot: command.slot,
          udpPort: command.udpPort,
        });
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.invalidCommand,
        });
        return;
      }
      const known = sessions.get(command.sessionId);
      if (known !== undefined) {
        // Повтор StartSession (переотправка оркестратором): второй контейнер не
        // создаём, повторяем текущее состояние.
        yield* Effect.logInfo("StartSession for a known session", {
          sessionId: command.sessionId,
          phase: known.phase,
        });
        if (known.phase === "ready") {
          yield* emit({
            _tag: "StreamReady",
            sessionId: known.sessionId,
            streamUrl: known.streamUrl,
            protected: known.masterToken !== undefined,
            sharedKeyboard: known.sharedKeyboard,
          });
          yield* emit({
            _tag: "GameState",
            sessionId: known.sessionId,
            running: known.gameRunning,
          });
        }
        return;
      }
      // Своя игра — только с пакетом на этом воркере (Docker не трогаем).
      if (
        command.ownGame !== undefined &&
        !Option.match(ownGameSource(config, command.ownGame), {
          onNone: () => false,
          onSome: isDirectory,
        })
      ) {
        yield* Effect.logError("Own game package is missing", {
          sessionId: command.sessionId,
          ownGame: formatOwnGame(command.ownGame),
          gamesDir: Option.getOrUndefined(config.gamesDir),
        });
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.ownGameMissing,
        });
        return;
      }
      // EGS-игра — только с уже установленной игрой на этом воркере (Docker не
      // трогаем), как своя игра выше.
      if (
        command.egs !== undefined &&
        !isDirectory(egsGameDir(config, command.egs.appName))
      ) {
        yield* Effect.logError("EGS game is missing", {
          sessionId: command.sessionId,
          appName: command.egs.appName,
        });
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.ownGameMissing,
        });
        return;
      }
      // Scratch сессий — на общем диске хоста: без запаса места не стартуем.
      if (
        !(yield* hasFreeSpace(freeSpace, config.scratchDir, config.minFreeGb))
      ) {
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.noSpace,
        });
        return;
      }
      const session = yield* register({
        sessionId: command.sessionId,
        userId: command.userId,
        baseVersion: command.profile?.version ?? null,
        appId: command.appId,
        ownGame: command.ownGame,
        egs:
          command.egs !== undefined
            ? { appName: command.egs.appName }
            : undefined,
        slot: command.slot,
        name: containerName(command.sessionId),
      });
      yield* Effect.logInfo("StartSession accepted", {
        sessionId: command.sessionId,
        slot: command.slot,
        udpPort: command.udpPort,
        appId: command.appId,
        ...(command.ownGame !== undefined
          ? { ownGame: formatOwnGame(command.ownGame) }
          : {}),
        profileVersion: command.profile?.version ?? null,
      });
      const password = sessionPassword();
      // Оркестратор прислал токен владельца (задача 4) — агент сам заводит
      // главный ключ Selkies и готовит таблицу «только владелец»; без
      // streamToken сессия идёт без защищённого режима, как раньше.
      const masterToken =
        command.streamToken !== undefined ? streamMasterToken() : undefined;
      const access: Session["access"] =
        command.streamToken !== undefined
          ? {
              version: 0,
              tokens: [
                {
                  token: command.streamToken,
                  role: "controller",
                  slot: 1,
                  mkControl: true,
                },
              ],
            }
          : undefined;
      yield* Effect.forkIn(
        lifecycle(session, {
          spec: sessionSpec(config, command, password, masterToken),
          profile: command.profile,
          steamLogin: command.steamLogin,
          steamLoginResetAt: command.steamLoginResetAt,
          egs: command.egs,
          password,
          masterToken,
          access,
        }),
        scope,
      );
    });

  return {
    untilStop,
    prepareSteam,
    launch,
    lifecycle,
    register,
    invalidStart,
    start,
  };
};

export type Launch = ReturnType<typeof makeLaunch>;
