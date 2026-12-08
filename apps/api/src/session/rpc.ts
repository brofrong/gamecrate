// Хендлеры группы `session.*`: сессии текущего пользователя.
import type { Db } from "@cg/db";
import {
  AccessDenied,
  CurrentUser,
  EpicUnavailable,
  GameNotOwned,
  isTerminalSessionState,
  maxInputAgeMs,
  NoMinutes,
  NoServer,
  SessionNotFound,
  SessionRpcs,
  type SessionView,
} from "@cg/rpc";
import { Effect, Stream } from "effect";
import { SessionEvents } from "./SessionEvents";
import * as SessionRepo from "./SessionRepo";

/** Как часто `session.watch` перечитывает сессию без уведомлений (`playedSeconds`, `idleDeadline`). */
const watchRefresh = "5 seconds";

/** Представление без `timing.serverNow`: оно меняется с каждым чтением. */
const comparable = (view: SessionView) =>
  view.timing === null
    ? view
    : { ...view, timing: { ...view.timing, serverNow: "" } };

/**
 * Одинаковые ли представления для `Stream.changesWith`: `timing.serverNow`
 * не в счёт — иначе поток слал бы повтор на каждый тик только потому, что
 * прошло время (сайт считает прошедшее время сам от последнего `serverNow`).
 */
export const sameView = (a: SessionView, b: SessionView) =>
  JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));

/**
 * Поток представлений сессии: подписка на `session_changed` оформляется до
 * чтения текущего состояния (изменение между ними не теряется), дальше —
 * перечитывание по уведомлению с этим id и по таймеру; одинаковые подряд
 * не повторяются; после `ended`/`failed` поток завершается.
 */
const watch = (
  userId: string,
  sessionId: string,
): Stream.Stream<SessionView, SessionNotFound, Db | SessionEvents> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const events = yield* SessionEvents;
      const subscription = yield* events.subscribe;
      const read = SessionRepo.ownView(userId, sessionId).pipe(
        Effect.flatMap((view) =>
          view === undefined
            ? Effect.fail(new SessionNotFound({ sessionId }))
            : Effect.succeed(view),
        ),
      );
      const initial = yield* read;
      const triggers = Stream.merge(
        Stream.fromSubscription(subscription).pipe(
          Stream.filter((id) => id === sessionId),
        ),
        Stream.tick(watchRefresh).pipe(Stream.drop(1)),
      );
      return Stream.concat(
        Stream.succeed(initial),
        Stream.mapEffect(triggers, () => read),
      ).pipe(
        Stream.changesWith(sameView),
        Stream.takeUntil((view) => isTerminalSessionState(view.state)),
      );
    }),
  );

/**
 * `sameView`, но для `session.watchActive`, где представления может не быть:
 * `null` равен только `null`, иначе сравниваются через `sameView`.
 */
const sameActiveView = (a: SessionView | null, b: SessionView | null) =>
  a === null || b === null ? a === b : sameView(a, b);

/**
 * Поток активной сессии пользователя: подписка на `session_changed`
 * оформляется до чтения текущего состояния (изменение между ними не
 * теряется), дальше — перечитывание по уведомлению о своей сессии
 * (`SessionRepo.isOwnSession`, чужие уведомления игнорируются) и по таймеру;
 * одинаковые подряд не повторяются; поток не завершается — своя сессия может
 * закончиться и начаться снова.
 */
const watchActive = (
  userId: string,
): Stream.Stream<SessionView | null, never, Db | SessionEvents> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const events = yield* SessionEvents;
      const subscription = yield* events.subscribe;
      const read = SessionRepo.activeView(userId);
      const initial = yield* read;
      const triggers = Stream.merge(
        Stream.fromSubscription(subscription).pipe(
          Stream.filterEffect((id) => SessionRepo.isOwnSession(userId, id)),
        ),
        Stream.tick(watchRefresh).pipe(Stream.drop(1)),
      );
      return Stream.concat(
        Stream.succeed(initial),
        Stream.mapEffect(triggers, () => read),
      ).pipe(Stream.changesWith(sameActiveView));
    }),
  );

export const SessionRpcHandlers = SessionRpcs.toLayer(
  Effect.gen(function* () {
    const events = yield* SessionEvents;
    return SessionRpcs.of({
      "session.start": ({ appId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const result = yield* SessionRepo.startSession(current.id, appId);
          if (result === "Blocked") return yield* new AccessDenied();
          if (result === "NotOwned") return yield* new GameNotOwned({ appId });
          if (result === "NoServer") return yield* new NoServer();
          if (result === "NoMinutes") return yield* new NoMinutes();
          if (SessionRepo.isEpicUnavailableResult(result))
            return yield* new EpicUnavailable({ reason: result.reason });
          return result;
        }),
      "session.active": () =>
        CurrentUser.use((current) => SessionRepo.activeView(current.id)),
      "session.watchActive": () =>
        Stream.unwrap(
          CurrentUser.use((current) =>
            Effect.succeed(watchActive(current.id)),
          ),
        ).pipe(Stream.provideService(SessionEvents, events)),
      "session.watch": ({ sessionId }) =>
        Stream.unwrap(
          CurrentUser.use((current) =>
            Effect.succeed(watch(current.id, sessionId)),
          ),
        ).pipe(Stream.provideService(SessionEvents, events)),
      "session.heartbeat": ({ sessionId, inputAgeMs, queueOnly }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const accepted = yield* SessionRepo.heartbeat(
            current.id,
            sessionId,
            SessionRepo.clampInputAge(inputAgeMs, maxInputAgeMs),
            queueOnly ?? false,
          );
          if (!accepted) return yield* new SessionNotFound({ sessionId });
        }),
      "session.stop": ({ sessionId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const found = yield* SessionRepo.requestStop(current.id, sessionId);
          if (!found) return yield* new SessionNotFound({ sessionId });
        }),
    });
  }),
);
