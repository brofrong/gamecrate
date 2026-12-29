import { join } from "node:path";
import type {
  EgsLaunch,
  ProfileRef,
  SharedMount,
  SteamLoginSeed,
} from "@cg/rpc";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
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
import {
  EGS_PROTON_BUILD,
  installDirOf,
  needsPrefix,
  sessionProtonTool,
} from "../PrefixTemplate";
import {
  cachedPrefix,
  dropLocalCaches,
  templateDir,
  touchPrefix,
} from "../prefixCache";
import {
  type FetchedProfile,
  fetchProfile,
  type ProfileError,
  putProfile,
} from "../profile/HomeProfile";
import { initialDialogState } from "../stageOutput";
import { CONNECTION_LOG } from "../steam/connectionLog";
import { wantsWindowsVersion } from "../steam/gameQuirks";
import {
  clearSteamLogin,
  disableShaderPreCaching,
  seedSteamLogin,
  seedWindowsVersion,
  setLaunchOptions,
} from "../steam/seedContainer";
import { ShareCommand, sharedPath } from "../SharedLibrary";
import { SHARED_KEYBOARD_LABEL, streamMasterToken } from "../StreamAccess";
import { PROTON_TOOL, readTool } from "../SteamTools";
import { activeTools, localSteamapps, type ToolsLayers } from "../toolsSlots";
import type { Checks } from "./checks";
import type { Cleanup } from "./cleanup";
import { isEgs, isOwn } from "./commands";
import { failReasons } from "./constants";
import { makeRoom } from "./keptSessions";
import type { SupervisorBase } from "./deps";
import type { GpuFacts } from "./gpuFacts";
import { isHomeGated, markHomeReady, openHomeGate } from "./homeGate";
import { formatOwnGame } from "./labels";
import { Abort, type Session, type StartSession } from "./session";
import {
  containerName,
  isDirectory,
  resolveOwnGameDir,
  sessionPassword,
  sessionSpec,
  streamUrlFor,
} from "./specs";
import type { StreamAccess } from "./streamAccess";
import { prewarm } from "./prewarm";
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
  gpuFacts,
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
  Pick<Cleanup, "finish" | "fail"> & { readonly gpuFacts: GpuFacts }) => {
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
      // Иначе при старте игры блокирует окно «Processing Vulkan shaders … Skip».
      const tools = activeTools(config);
      const proton = readTool(
        tools?.steamapps ?? localSteamapps(config),
        PROTON_TOOL,
      );
      yield* disableShaderPreCaching({
        container: session.name,
        ...(proton !== undefined && {
          proton: { appId: PROTON_TOOL, buildId: proton.buildId },
        }),
      }).pipe(
        withServices,
        Effect.catchTag("SeedError", (error) =>
          Effect.logWarning("Disabling Steam shader pre-caching failed", {
            sessionId: session.sessionId,
            error: error.message,
          }),
        ),
      );
      if (wantsWindowsVersion(session.appId)) {
        const steamapps = localSteamapps(config);
        const installDir = installDirOf(steamapps, session.appId);
        yield* seedWindowsVersion({
          container: session.name,
          appId: session.appId,
          use:
            session.shared !== undefined ||
            (installDir !== undefined &&
              needsPrefix(join(steamapps, "common", installDir))),
        }).pipe(
          withServices,
          Effect.catchTag("SeedError", (error) =>
            Effect.logWarning("Choosing the Windows version failed", {
              sessionId: session.sessionId,
              error: error.message,
            }),
          ),
        );
      }
      // Не вышло — игра идёт без обёртки `cg-game-exit`, её конец будет `unknown`.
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
      // В шаблоне клиента журнал уже не пуст: ответ на посев ищем только после этого
      // смещения. Не узнали — сессия идёт без наблюдения за посевом.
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

  /** Игру из хранилища не прогреваем: чтение по сети спорило бы с самой игрой. */
  const gameDirs = (session: Session): ReadonlyArray<string> => {
    if (session.shared !== undefined || session.ownGame !== undefined)
      return [];
    // Копия префикса на SCRATCH_DIR быстрая и без прогрева.
    const prefix =
      cachedPrefix(config, session.appId) === undefined
        ? [templateDir(config, session.appId)]
        : [];
    if (session.egs !== undefined)
      return [...prefix, egsGameDir(config, session.egs.appName)];
    const steamapps = localSteamapps(config);
    const installDir = installDirOf(steamapps, session.appId);
    return installDir === undefined
      ? []
      : [...prefix, join(steamapps, "common", installDir)];
  };

  /** Код обмена EGS — секрет: кладётся файлом, не в env и не в метки. */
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
      const profileFailed = (cause: ProfileError) =>
        new Abort({
          reason:
            cause.stage === "size"
              ? failReasons.profileTooLarge
              : failReasons.profileRestore,
          cause,
        });
      yield* reportStage(session, "computer");
      const fetching = yield* fetchProfile({
        container: session.name,
        userId: session.userId,
        profile,
      }).pipe(
        withServices,
        Effect.mapError(profileFailed),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* prepare(session.overlays).pipe(
        withServices,
        Effect.mapError(dockerStart),
      );
      yield* docker.create(spec).pipe(Effect.mapError(dockerStart));
      session.created = true;
      // Метки общей клавиатуры и ворот приходят из образа, а не из спеки агента. Сбой
      // inspect не валит сессию: клавиатура считается не общей, а дом готовится до старта,
      // как у старого образа.
      const inspected = yield* docker.inspect(session.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Reading session image labels failed", {
            sessionId: session.sessionId,
            error: error.message,
          }).pipe(Effect.as(undefined)),
        ),
      );
      session.sharedKeyboard = inspected?.labels[SHARED_KEYBOARD_LABEL] === "1";
      const putHome = (fetched: FetchedProfile) =>
        Effect.gen(function* () {
          if (egs !== undefined)
            yield* putExchangeCode(docker, session.name, egs.exchangeCode).pipe(
              Effect.mapError(dockerStart),
            );
          yield* putProfile(session.name, fetched).pipe(
            withServices,
            Effect.mapError(profileFailed),
          );
          if (!isOwn(session) && !isEgs(session))
            yield* prepareSteam(session, steamLogin, steamLoginResetAt);
          yield* markHomeReady(config, session.sessionId).pipe(
            Effect.mapError(dockerStart),
          );
        });
      const start = docker
        .start(session.name)
        .pipe(Effect.mapError(dockerStart));
      let from: FetchedProfile["from"];
      if (inspected !== undefined && isHomeGated(inspected)) {
        yield* start;
        const fetched = yield* Fiber.join(fetching);
        from = fetched.from;
        yield* Effect.all([putHome(fetched), gpuFacts.learn(session.name)], {
          concurrency: 2,
          discard: true,
        });
        yield* openHomeGate(docker, session.name).pipe(
          Effect.mapError(dockerStart),
        );
      } else {
        const fetched = yield* Fiber.join(fetching);
        from = fetched.from;
        // Код обмена EGS, профиль, посев входа и старт — по одному монтированию
        // volatile-слоёв: любой putArchive в незапущенный контейнер вне holdVolumes
        // сам смонтирует и размонтирует слои, и docker start упадёт с EINVAL.
        yield* Effect.scoped(
          Effect.gen(function* () {
            // withServices заменил бы весь контекст вместе со Scope.
            yield* holdVolumes(session.overlays).pipe(
              Effect.provideService(AgentConfig, config),
              Effect.provideService(DockerClient, docker),
              Effect.mapError(dockerStart),
            );
            yield* putHome(fetched);
            yield* start;
          }),
        );
        // Метки прочитать не вышло: образ может оказаться с воротами.
        if (inspected === undefined)
          yield* openHomeGate(docker, session.name).pipe(
            Effect.mapError(dockerStart),
          );
      }
      // Своя игра и EGS-игра: этап остаётся `computer`, пока нет обёртки
      // игры (`cg-session-stage --own`/`--egs`).
      if (!isOwn(session) && !isEgs(session))
        yield* reportStage(session, "steam");
      yield* Effect.logInfo("Session container started", {
        sessionId: session.sessionId,
        slot: session.slot,
        profile: from,
        steamLoginSeeded: session.seeded,
        steamLoginCleared: session.loginResetAt !== undefined,
      });
      // Не раньше: тома Docker лежат на том же медленном диске, и под чтением игры их создание и
      // монтирование встают на десятки секунд.
      const warmDirs = gameDirs(session);
      if (warmDirs.length > 0)
        yield* prewarm(warmDirs).pipe(
          Effect.flatMap((warmed) =>
            Effect.logInfo("Game files prewarmed", {
              sessionId: session.sessionId,
              files: warmed.files,
              mib: Math.round(warmed.bytes / 1024 ** 2),
            }),
          ),
          Effect.forkIn(session.scope),
        );
      // Секреты регистрируются до `startTails`: контейнер уже стартовал, и первые
      // строки хвоста иначе уйдут немаскированными.
      const sink = yield* Effect.serviceOption(LogSink);
      if (Option.isSome(sink)) sink.value.addSecret(password);
      session.password = password;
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
    }).pipe(Effect.scoped);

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
      // Scope закрывается до finish/fail: после Stopped/Failed этапов нет. `Abort`
      // опроса этапов (образ без своих игр) обрывает сессию, а обычный конец опроса
      // (`visible`, скрипта нет) — нет.
      yield* Effect.scoped(
        Effect.gen(function* () {
          // Подхвачен по StopSession — без StreamReady.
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
      // На случай прерывания fiber снаружи, минуя settle; повторный `Scope.close` — no-op.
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
          | "shared"
          | "created"
          | "phase"
          | "gameRunning"
          | "cloudBaseline"
          | "gpuFactsGiven"
        >
      >,
  ) =>
    Effect.gen(function* () {
      const tools =
        fields.ownGame === undefined && fields.egs === undefined
          ? activeTools(config)
          : undefined;
      const prefix =
        fields.ownGame === undefined && fields.shared === undefined
          ? cachedPrefix(config, fields.appId)
          : undefined;
      if (prefix !== undefined) yield* touchPrefix(config, prefix);
      const session: Session = {
        ...fields,
        ownGame: fields.ownGame,
        egs: fields.egs,
        shared: fields.shared,
        overlays: sessionLayers(
          config,
          fields.sessionId,
          fields.shared,
          fields.shared === undefined
            ? undefined
            : localProtonBuild(fields.egs, tools),
          tools,
          prefix,
        ),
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
        // Узнаётся из inspect в `launch`/`adoptRunning`.
        sharedKeyboard: false,
        gpuFactsGiven: fields.gpuFactsGiven ?? false,
        scope: yield* Scope.make(),
        accessLock: yield* Semaphore.make(1),
      };
      sessions.set(session.sessionId, session);
      return session;
    });

  /**
   * Префикс из хранилища годится, только если его создал тот же Proton, что
   * запустит игру здесь: EGS-игры идут на своём GE-Proton, Steam — на Proton
   * Experimental этого воркера.
   */
  const localProtonBuild = (
    egs: Session["egs"],
    tools: ToolsLayers | undefined,
  ) =>
    egs !== undefined
      ? EGS_PROTON_BUILD
      : sessionProtonTool(config, tools)?.build;

  const invalidShared = (shared: SharedMount) => {
    try {
      for (const path of [
        shared.version,
        ...(shared.prefix !== undefined ? [shared.prefix.path] : []),
        ...shared.runtimes,
      ])
        sharedPath(config, path);
      return false;
    } catch {
      return true;
    }
  };

  /** `undefined` — команду можно исполнять. */
  const invalidStart = (command: StartSession) => {
    if (!isValidId(command.sessionId)) return "sessionId";
    if (!isValidId(command.userId)) return "userId";
    if (command.slot < 0 || command.slot >= config.slots) return "slot";
    if (command.udpPort !== config.udpPortBase + command.slot) return "udpPort";
    if (command.egs !== undefined && !isValidId(command.egs.appName))
      return "egs.appName";
    if (command.shared !== undefined && invalidShared(command.shared))
      return "shared";
    return undefined;
  };

  /** В хранилище — асинхронно: `isDirectory` на зависшем NFS встал бы вместе с агентом. */
  const egsGamePresent = (appName: string, shared: SharedMount | undefined) =>
    shared === undefined
      ? Effect.sync(() => isDirectory(egsGameDir(config, appName)))
      : Effect.gen(function* () {
          const share = yield* ShareCommand;
          return yield* share
            .exists(join(sharedPath(config, shared.version), "egs", appName))
            .pipe(Effect.orElseSucceed(() => false));
        });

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
        // Переотправка оркестратором: второй контейнер не создаём.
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
      const ownGameDir =
        command.ownGame === undefined
          ? undefined
          : Option.getOrUndefined(
              yield* resolveOwnGameDir(config, command.ownGame),
            );
      if (command.ownGame !== undefined && ownGameDir === undefined) {
        yield* Effect.logError("Own game package is missing", {
          sessionId: command.sessionId,
          ownGame: formatOwnGame(command.ownGame),
          gamesDir: Option.getOrUndefined(config.gamesDir),
          sharedLibraryDir: Option.getOrUndefined(config.sharedLibraryDir),
        });
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.ownGameMissing,
        });
        return;
      }
      if (
        command.egs !== undefined &&
        !(yield* egsGamePresent(command.egs.appName, command.shared))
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
      const enoughSpace = hasFreeSpace(
        freeSpace,
        config.scratchDir,
        config.minFreeGb,
      );
      if (
        !(yield* enoughSpace) &&
        !(yield* withServices(
          dropLocalCaches.pipe(
            Effect.andThen(makeRoom(freeSpace, config.scratchDir)),
          ),
        ))
      ) {
        yield* emit({
          _tag: "Failed",
          sessionId: command.sessionId,
          reason: failReasons.noSpace,
        });
        return;
      }
      const facts = gpuFacts.known();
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
        shared: command.shared,
        slot: command.slot,
        name: containerName(command.sessionId),
        gpuFactsGiven: facts !== undefined,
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
      // Главный ключ Selkies заводит агент; без streamToken стрим не защищён.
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
          spec: sessionSpec(config, command, password, {
            masterToken,
            ownGameDir,
            gpuFacts: facts,
          }),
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
