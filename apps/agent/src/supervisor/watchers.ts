import type { GameEnd, GameEndReason, SessionStage } from "@cg/rpc";
import { Clock, Duration, Effect, Ref } from "effect";
import { isGone } from "../DockerClient";
import { MetricsAccumulator } from "../SessionMetrics";
import {
  initialDialogState,
  nextDialog,
  parseStageOutput,
} from "../stageOutput";
import { awaitSteamLogon, connectionLogTail } from "../steam/connectionLog";
import type { Checks } from "./checks";
import { commands, gameCommands, isEgs, isOwn } from "./commands";
import {
  CLOUD_POLL,
  CLOUD_START_TIMEOUT,
  CLOUD_TIMEOUT,
  failReasons,
  GAME_POLL,
  LOGIN_LOG_POLL,
  LOGIN_LOG_TIMEOUT,
  SEEDED_LOGIN_TIMEOUT,
  STAGE_CHECK_TIMEOUT,
  STAGE_POLL,
  STAGE_SLOW_AFTER,
  STAGE_SLOW_POLL,
} from "./constants";
import type { SupervisorBase } from "./deps";
import type { GameFramesWatcher } from "./gameFrames";
import type { Metrics } from "./metrics";
import {
  isScriptStage,
  parseEgsExitReason,
  parseGameExit,
  stageRank,
} from "./parsers";
import {
  Abort,
  CheckFailed,
  type CloudBaseline,
  type Session,
} from "./session";

export const makeWatchers = ({
  docker,
  emit,
  exec,
  gameAlive,
  countCloudEvents,
  cloudEvents,
  finalMetrics,
  sampleGame,
  watchFrames,
}: Pick<SupervisorBase, "docker" | "emit"> &
  Pick<Checks, "exec" | "gameAlive" | "countCloudEvents" | "cloudEvents"> &
  Pick<Metrics, "finalMetrics" | "sampleGame"> &
  GameFramesWatcher) => {
  /** Файл `cg-game-exit` не прочитался — `unknown`. */
  const gameEnd = (
    session: Session,
  ): Effect.Effect<{ end: GameEnd; endReason?: GameEndReason }> =>
    exec(session, commands.gameExit).pipe(
      Effect.map(({ exitCode, stdout }) => {
        if (exitCode !== 0) return { end: "unknown" as const };
        const endReason = isEgs(session)
          ? parseEgsExitReason(stdout)
          : undefined;
        return {
          end: parseGameExit(stdout),
          ...(endReason !== undefined ? { endReason } : {}),
        };
      }),
      Effect.orElseSucceed(() => ({ end: "unknown" as const })),
    );

  const watchGame = (session: Session) =>
    Effect.gen(function* () {
      while (true) {
        const alive = yield* gameAlive(session).pipe(
          Effect.catchTag(["DockerError", "CheckFailed"], (error) =>
            Effect.logWarning("Game check failed", {
              sessionId: session.sessionId,
              error: error.message,
            }).pipe(Effect.as(session.gameRunning)),
          ),
        );
        if (alive !== session.gameRunning) {
          // Игра закрылась сама: обёртка уже записала код — её процесс потомок
          // `reaper`, по которому pgrep видит игру.
          const end = alive ? undefined : yield* gameEnd(session);
          const now = yield* Clock.currentTimeMillis;
          // Без точки прерывания между состоянием и отчётом: StopSession в этот момент
          // видит уже запущенную игру (закроет её и подождёт облако). Этап не раньше
          // `prepare`, даже если скрипт этапов молчит (старый образ): иначе сайт показал
          // бы «Запускаем Steam» поверх игры. Итог замеров уходит до `GameState` о выходе.
          yield* Effect.uninterruptible(
            Effect.suspend(() => {
              session.gameRunning = alive;
              if (alive)
                session.metrics = {
                  acc: new MetricsAccumulator(),
                  lastAt: now,
                };
              return Effect.andThen(
                alive
                  ? reportStage(session, isOwn(session) ? "loading" : "prepare")
                  : finalMetrics(session),
                emit({
                  _tag: "GameState",
                  sessionId: session.sessionId,
                  running: alive,
                  ...end,
                }),
              );
            }),
          );
          if (session.metrics !== undefined) {
            yield* Effect.forkScoped(sampleGame(session, session.metrics));
            yield* Effect.forkScoped(watchFrames(session, session.metrics));
          }
          yield* Effect.logInfo(alive ? "Game started" : "Game exited", {
            sessionId: session.sessionId,
          });
          if (!alive) return;
        }
        // Прервано остановкой — базу снимет finish прямо перед закрытием игры.
        if (alive && !isOwn(session) && !isEgs(session))
          session.cloudBaseline = yield* countCloudEvents(session);
        yield* Effect.sleep(GAME_POLL);
      }
    });

  /** Этапы только вперёд. `dialog` не задан — поле `SessionStage.dialog` не шлётся. */
  const reportStage = (
    session: Session,
    stage: SessionStage,
    dialog?: string | null,
  ) =>
    Effect.suspend(() => {
      if (stageRank(stage) <= stageRank(session.stage)) return Effect.void;
      session.stage = stage;
      return Effect.logInfo("Session stage", {
        sessionId: session.sessionId,
        stage,
      }).pipe(
        Effect.andThen(
          emit({
            _tag: "SessionStage",
            sessionId: session.sessionId,
            stage,
            ...(dialog === undefined ? {} : { dialog }),
          }),
        ),
      );
    });

  /**
   * Смена окна без продвижения этапа уходит отдельным отчётом мимо проверки «только
   * вперёд» (с уже известным этапом сессии, а до него — с этапом этого опроса).
   */
  const updateStage = (
    session: Session,
    stage: SessionStage,
    observedDialog: string | null,
  ) =>
    Effect.suspend(() => {
      const dialog = nextDialog(session.dialog, observedDialog);
      const prevCurrent = session.dialog.current;
      const movesForward = stageRank(stage) > stageRank(session.stage);
      // `visible` закрывает окно сразу, одним отчётом, не дожидаясь 2 опросов без окна.
      const forcedClose =
        movesForward && stage === "visible" && dialog.current !== null;
      session.dialog = forcedClose ? initialDialogState : dialog;
      const current = forcedClose ? null : dialog.current;
      const changed = current !== prevCurrent;

      const changeLog = !changed
        ? Effect.void
        : current !== null
          ? Effect.logInfo("Steam dialog appeared", {
              sessionId: session.sessionId,
              title: current,
            })
          : Effect.logInfo("Steam dialog gone", {
              sessionId: session.sessionId,
              title: prevCurrent,
            });

      if (forcedClose)
        return changeLog.pipe(
          Effect.andThen(reportStage(session, "visible", null)),
        );
      // На `visible` `dialog: null` шлём всегда: после перезапуска агента `current`
      // снова `null`, и оркестратор иначе так и держал бы прошлый заголовок.
      if (movesForward)
        return changeLog.pipe(
          Effect.andThen(
            reportStage(
              session,
              stage,
              stage === "visible" ? null : changed ? current : undefined,
            ),
          ),
        );
      if (changed)
        return changeLog.pipe(
          Effect.andThen(
            emit({
              _tag: "SessionStage",
              sessionId: session.sessionId,
              stage: session.stage ?? stage,
              dialog: current,
            }),
          ),
        );
      return changeLog;
    });

  /**
   * Код 126/127 — скрипта нет (старый образ): опрос кончается, этап сообщит `watchGame`.
   * Контейнера нет — молча кончается: сбой сессии решают проверки Selkies и игры.
   * `computer` от `--own`/`--egs` — ответ (обёртки ещё нет), а не сбой. Код 2 на `--own`
   * — образ без своих игр: его `cg-launch` не знает `CG_GAME` и запустит Steam. Код 2
   * на `--egs` — старый образ разбирает `--egs` как числовой appid. У Steam-игры код 2 —
   * обычный сбой проверки.
   */
  const watchStage = (session: Session) =>
    Effect.gen(function* () {
      let seen = session.stage;
      let seenAt = yield* Clock.currentTimeMillis;
      while (true) {
        const polled = yield* docker
          .exec(session.name, gameCommands(session).stage, {
            timeout: STAGE_CHECK_TIMEOUT,
          })
          .pipe(
            Effect.flatMap(
              ({
                exitCode,
                stdout,
              }): Effect.Effect<
                { stage: SessionStage; dialog: string | null } | "missing",
                Abort | CheckFailed
              > => {
                const { stage, dialog } = parseStageOutput(stdout);
                if (exitCode === 126 || exitCode === 127)
                  return Effect.succeed("missing" as const);
                if (exitCode === 2 && isOwn(session))
                  return Effect.logError(
                    "Session image has no own-game support: cg-session-stage --own exited with 2",
                    { sessionId: session.sessionId },
                  ).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Abort({
                          reason: failReasons.ownGameMissing,
                          cause: "session image without own-game support",
                        }),
                      ),
                    ),
                  );
                if (exitCode === 2 && isEgs(session))
                  return Effect.logError(
                    "Session image has no EGS support: cg-session-stage --egs exited with 2",
                    { sessionId: session.sessionId },
                  ).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Abort({
                          reason: failReasons.egsUnsupported,
                          cause: "session image without EGS support",
                        }),
                      ),
                    ),
                  );
                return exitCode === 0 &&
                  (isScriptStage(stage) ||
                    ((isOwn(session) || isEgs(session)) &&
                      stage === "computer"))
                  ? Effect.succeed({ stage: stage as SessionStage, dialog })
                  : Effect.fail(
                      new CheckFailed({
                        message: `cg-session-stage exited with ${exitCode}: ${JSON.stringify(stage.slice(0, 40))}`,
                      }),
                    );
              },
            ),
            Effect.catchTag(["DockerError", "CheckFailed"], (error) =>
              error._tag === "DockerError" && isGone(error)
                ? Effect.succeed("gone" as const)
                : Effect.logWarning("Stage check failed", {
                    sessionId: session.sessionId,
                    error: error.message,
                  }).pipe(Effect.as(undefined)),
            ),
          );
        if (polled === "gone") return;
        if (polled === "missing")
          return yield* Effect.logWarning(
            "Stage script is missing, stage polling stopped",
            { sessionId: session.sessionId },
          );
        if (polled !== undefined)
          yield* updateStage(session, polled.stage, polled.dialog);
        if (session.stage === "visible") return;
        const now = yield* Clock.currentTimeMillis;
        if (session.stage !== seen) {
          seen = session.stage;
          seenAt = now;
        }
        yield* Effect.sleep(
          // Окно ждёт подтверждения следующими опросами: редкий опрос тянул бы его.
          session.dialog.streak === 0 &&
            now - seenAt >= Duration.toMillis(STAGE_SLOW_AFTER)
            ? STAGE_SLOW_POLL
            : STAGE_POLL,
        );
      }
    });

  /**
   * Отказ во входе — то же предупреждение, что у установщика (по нему ищут в логах),
   * без имени аккаунта и токена; сессию не трогает. Сбой чтения журнала логируется раз
   * за наблюдение: при застрявшем контейнере он сыпался бы каждый опрос.
   */
  const watchSeededLogin = (session: Session, offset: number) =>
    Effect.gen(function* () {
      const readFailureLogged = yield* Ref.make(false);
      return yield* awaitSteamLogon({
        read: docker.exec(session.name, connectionLogTail(offset)).pipe(
          Effect.map(({ stdout }) => stdout),
          Effect.catchTag("DockerError", (error) =>
            isGone(error)
              ? Effect.fail(error)
              : Ref.getAndSet(readFailureLogged, true).pipe(
                  Effect.flatMap((alreadyLogged) =>
                    alreadyLogged
                      ? Effect.void
                      : Effect.logWarning(
                          "Reading the Steam connection log failed",
                          {
                            sessionId: session.sessionId,
                            error: error.message,
                          },
                        ),
                  ),
                  Effect.as(""),
                ),
          ),
        ),
        poll: LOGIN_LOG_POLL,
        logTimeout: LOGIN_LOG_TIMEOUT,
        loginTimeout: SEEDED_LOGIN_TIMEOUT,
      });
    }).pipe(
      Effect.flatMap((outcome) =>
        outcome === "notAccepted"
          ? Effect.logWarning("Seeded Steam login was not accepted", {
              sessionId: session.sessionId,
              appId: session.appId,
            })
          : Effect.void,
      ),
      Effect.catchTag("DockerError", () => Effect.void),
    );

  /** База неизвестна — ждём весь таймаут (Steam успеет выгрузить) и сообщаем `false`. */
  const waitCloud = (session: Session, baseline: CloudBaseline) =>
    Effect.gen(function* () {
      if (baseline === "unknown") return yield* Effect.never;
      const startedAt = yield* Clock.currentTimeMillis;
      while (true) {
        const events = yield* cloudEvents(session);
        if (events !== "unknown") {
          const fresh = events.slice(baseline);
          if (fresh.includes("done")) return true;
          const waited = (yield* Clock.currentTimeMillis) - startedAt;
          if (
            fresh.length === 0 &&
            waited >= Duration.toMillis(CLOUD_START_TIMEOUT)
          )
            return false;
        }
        yield* Effect.sleep(CLOUD_POLL);
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: CLOUD_TIMEOUT,
        orElse: () => Effect.succeed(false),
      }),
    );

  return {
    gameEnd,
    watchGame,
    reportStage,
    updateStage,
    watchStage,
    watchSeededLogin,
    waitCloud,
  };
};

export type Watchers = ReturnType<typeof makeWatchers>;
