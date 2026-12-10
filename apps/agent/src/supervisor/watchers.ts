// Наблюдатели идущей сессии: процесс игры, этапы запуска, посеянный вход,
// выгрузка облака.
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
import type { Metrics } from "./metrics";
import {
  isScriptStage,
  parseEgsExitReason,
  parseGameExit,
  stageRank,
} from "./parsers";
import { Abort, CheckFailed, type CloudCount, type Session } from "./session";

export const makeWatchers = ({
  docker,
  emit,
  exec,
  gameAlive,
  cloudCount,
  finalMetrics,
  sampleGame,
}: Pick<SupervisorBase, "docker" | "emit"> &
  Pick<Checks, "exec" | "gameAlive" | "cloudCount"> &
  Pick<Metrics, "finalMetrics" | "sampleGame">) => {
  /**
   * Чем закончилась игра: файл `cg-game-exit`; нет или не прочитался —
   * `unknown`. У EGS-игры ещё и особая причина (`parseEgsExitReason`).
   */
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

  /**
   * Следит за процессом игры, пока он не завершится (после запуска). С
   * запуском игры начинаются замеры её ресурсов (`sampleGame`), итог замеров
   * уходит перед `GameState` о выходе.
   */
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
          // Игра закрылась сама: обёртка уже записала код (её процесс — потомок
          // `reaper`, по которому pgrep видит игру).
          const end = alive ? undefined : yield* gameEnd(session);
          const now = yield* Clock.currentTimeMillis;
          // Состояние и отчёт — без точки прерывания между ними: StopSession в этот
          // момент видит уже запущенную игру (и закроет её, и подождёт облако).
          // Игра запущена — этап не раньше `prepare`, даже если скрипт этапов
          // молчит (старый образ): иначе сайт показывал бы «Запускаем Steam» поверх игры.
          // У своей игры Steam нет: обёртка жива — сразу `loading`.
          // Итог замеров — до `GameState` о выходе (строка замеров уже есть,
          // когда оркестратор узнаёт о конце игры).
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
          if (session.metrics !== undefined)
            yield* Effect.forkScoped(sampleGame(session, session.metrics));
          yield* Effect.logInfo(alive ? "Game started" : "Game exited", {
            sessionId: session.sessionId,
          });
          if (!alive) return;
        }
        // Игра идёт: база облака — на этот опрос. Прервано остановкой — базу снимет
        // finish прямо перед SIGTERM. У своей игры и у EGS-игры облака нет.
        if (alive && !isOwn(session) && !isEgs(session))
          session.cloudBaseline = yield* cloudCount(session);
        yield* Effect.sleep(GAME_POLL);
      }
    });

  /**
   * Отчёт об этапе, если он дальше отправленного (этапы только вперёд).
   * `dialog` — явно включить поле `SessionStage.dialog` в этот отчёт (задача
   * 4, окно Steam-клиента на `visible`); нет — поле не шлётся (как раньше).
   */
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
   * Обновляет сглаженное окно Steam-клиента (`Session.dialog`) по наблюдению
   * этого опроса и логирует появление/исчезновение (задача 4). На `visible`
   * с окном, которое ещё не сброшено сглаживанием, — один отчёт `SessionStage`
   * с `dialog: null` вместо отдельного «пропало» (Review Focus 4); иначе —
   * обычный `reportStage`, и, если `current` сменился на этом опросе, но этап
   * не продвинулся вперёд, — отдельный отчёт мимо проверки «только вперёд»
   * (используется уже известный этап сессии, а до первого известного этапа —
   * этап этого самого опроса).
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
      // `visible` закрывает ещё не сглаженное окно сразу, одним отчётом —
      // не дожидаясь 2 опросов подряд без окна (Review Focus 4).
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
      // На `visible` поле `dialog` шлём всегда (даже без изменения этой
      // сессии): после перезапуска агента `current` снова `null`, и если
      // оркестратор ещё держит прошлый заголовок — без явного `null` здесь
      // он никогда не узнает, что окно закрыто (Review F3).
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
   * Опрос этапа запуска до `visible`; этап долго не меняется — реже. Сбой
   * проверки (таймаут, код выхода, непонятный ответ) — предупреждение, опрос
   * продолжается. Скрипта нет или он не исполняемый (код 126/127, старый
   * образ) — одно предупреждение, и опрос
   * заканчивается: этап `prepare` (своя игра — `loading`) тогда сообщит
   * `watchGame`. Контейнера нет — опрос молча заканчивается: сбой сессии
   * решают проверки Selkies и игры. Своя игра и EGS-игра: `cg-session-stage
   * --own`/`--egs` печатают и `computer` (обёртки ещё нет) — это ответ, а не
   * сбой. Код 2 на `--own` (непонятный аргумент) — образ сессии без своих
   * игр: его `cg-launch` не знает `CG_GAME` и запускает Steam, игры не будет —
   * `Abort` (`ownGameMissing`). Код 2 на `--egs` по той же причине — у скрипта
   * нет ветки `--egs` (старый образ без поддержки EGS), он пробует разобрать
   * `--egs` как числовой appid и падает на этом — `Abort` (`egsUnsupported`).
   * У Steam-игры код 2 — обычный сбой проверки.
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
          now - seenAt >= Duration.toMillis(STAGE_SLOW_AFTER)
            ? STAGE_SLOW_POLL
            : STAGE_POLL,
        );
      }
    });

  /**
   * Посеянный вход: Steam не принял его (`awaitSteamLogon` — `notAccepted`) —
   * то же предупреждение, что у установщика (по нему ищут в логах), без имени
   * аккаунта и токена. Сессию не трогает. Сбой чтения журнала — предупреждение,
   * опрос продолжается, но само предупреждение — не чаще раза за наблюдение
   * (иначе при застрявшем контейнере оно сыпалось бы раз в `LOGIN_LOG_POLL` до
   * `SEEDED_LOGIN_TIMEOUT`); контейнера нет — наблюдение молча кончается.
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

  /**
   * Маркер облака вырос относительно базы (ждём до CLOUD_TIMEOUT). База неизвестна —
   * сравнивать не с чем: ждём всё время (Steam успеет выгрузить) и сообщаем `false`.
   */
  const waitCloud = (session: Session, baseline: CloudCount) =>
    Effect.gen(function* () {
      if (baseline === "unknown") return yield* Effect.never;
      while (true) {
        const count = yield* cloudCount(session);
        if (count !== "unknown" && count > baseline) return true;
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
