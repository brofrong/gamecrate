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
  WindowsUnavailable,
} from "@cg/rpc";
import { DateTime, Effect, Stream } from "effect";
import { SessionEvents } from "./SessionEvents";
import * as SessionRepo from "./SessionRepo";
import { SessionWindows } from "./SessionWindows";
import * as StreamHealth from "./StreamHealth";

/** Как часто `session.watch` перечитывает сессию без уведомлений (`playedSeconds`, `idleDeadline`). */
const watchRefresh = "5 seconds";

const comparable = (view: SessionView) =>
  view.timing === null
    ? view
    : { ...view, timing: { ...view.timing, serverNow: "" } };

/**
 * `timing.serverNow` не в счёт: иначе поток слал бы повтор на каждый тик
 * (сайт сам считает прошедшее время от последнего `serverNow`).
 */
export const sameView = (a: SessionView, b: SessionView) =>
  JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));

/** Подписка на `session_changed` оформляется до первого чтения: изменение между ними не теряется. */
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

const sameActiveView = (a: SessionView | null, b: SessionView | null) =>
  a === null || b === null ? a === b : sameView(a, b);

/**
 * Подписка — до первого чтения, как в `watch`. Поток не завершается: своя
 * сессия может закончиться и начаться снова.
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
    const windows = yield* SessionWindows;

    /** Окна — только владельцу активной сессии: гостю переключать их нельзя. */
    const askWindows = (sessionId: string, focus?: string) =>
      Effect.gen(function* () {
        const current = yield* CurrentUser;
        const view = yield* SessionRepo.ownView(current.id, sessionId);
        if (view === undefined || isTerminalSessionState(view.state))
          return yield* new SessionNotFound({ sessionId });
        if (!view.streamReady) return yield* new WindowsUnavailable();
        return yield* windows.ask(sessionId, focus);
      });

    return SessionRpcs.of({
      "session.start": ({ appId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const result = yield* SessionRepo.startSession(
            current.id,
            current.role,
            appId,
          );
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
          CurrentUser.use((current) => Effect.succeed(watchActive(current.id))),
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
      "session.reportStream": ({ sessionId, points }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const now = yield* DateTime.nowAsDate;
          const frames = yield* StreamHealth.record(
            current.id,
            sessionId,
            points,
            now,
          );
          if (frames === undefined)
            return yield* new SessionNotFound({ sessionId });
          return frames;
        }),
      "session.stop": ({ sessionId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const found = yield* SessionRepo.requestStop(current.id, sessionId);
          if (!found) return yield* new SessionNotFound({ sessionId });
        }),
      "session.windows": ({ sessionId }) => askWindows(sessionId),
      "session.focusWindow": ({ sessionId, windowId }) =>
        askWindows(sessionId, windowId),
    });
  }),
);
