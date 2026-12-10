import type { Db } from "@cg/db";
import {
  CurrentGuest,
  CurrentUser,
  GuestNotFound,
  KeyboardShareUnavailable,
  maxInputAgeMs,
  NoFreeGamepad,
  type ShareGuestView,
  ShareGuestRpcs,
  type ShareOwnerView,
  ShareRpcs,
  ShareUnavailable,
  SessionNotFound,
} from "@cg/rpc";
import { DateTime, Effect, Stream } from "effect";
import { clampInputAge } from "../session/SessionRepo";
import { SessionEvents } from "../session/SessionEvents";
import * as ShareRepo from "./ShareRepo";

/** Как часто `share.watch` перечитывает сессию без уведомлений (`pending`, `guests[].online`). */
const watchRefresh = "5 seconds";

const sameOwnerView = (a: ShareOwnerView, b: ShareOwnerView) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * `session_changed` несёт правки и `sessions`, и `session_guests`. Подписка — до первого
 * чтения, чтобы не потерять изменение между ними.
 */
const watch = (
  ownerId: string,
  sessionId: string,
): Stream.Stream<ShareOwnerView, SessionNotFound, Db | SessionEvents> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const events = yield* SessionEvents;
      const subscription = yield* events.subscribe;
      const read = ShareRepo.ownerView(ownerId, sessionId).pipe(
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
      ).pipe(Stream.changesWith(sameOwnerView));
    }),
  );

export const ShareRpcHandlers = ShareRpcs.toLayer(
  Effect.gen(function* () {
    const events = yield* SessionEvents;
    return ShareRpcs.of({
      "share.watch": ({ sessionId }) =>
        Stream.unwrap(
          CurrentUser.use((current) =>
            Effect.succeed(watch(current.id, sessionId)),
          ),
        ).pipe(Stream.provideService(SessionEvents, events)),
      "share.create": ({ sessionId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const result = yield* ShareRepo.createLink(current.id, sessionId);
          if (result._tag === "SessionNotFound")
            return yield* new SessionNotFound({ sessionId });
          if (result._tag === "ShareUnavailable")
            return yield* new ShareUnavailable({ reason: result.reason });
          return { code: result.code };
        }),
      "share.revoke": ({ sessionId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const result = yield* ShareRepo.revoke(current.id, sessionId);
          if (result._tag === "SessionNotFound")
            return yield* new SessionNotFound({ sessionId });
        }),
      "share.setGuest": ({ guestId, gamepad, keyboard, mouse }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const result = yield* ShareRepo.setGuest(
            current.id,
            guestId,
            gamepad,
            keyboard,
            mouse,
          );
          if (result._tag === "SessionNotFound")
            return yield* new SessionNotFound({ sessionId: result.sessionId });
          if (result._tag === "GuestNotFound")
            return yield* new GuestNotFound();
          if (result._tag === "NoFreeGamepad")
            return yield* new NoFreeGamepad();
          if (result._tag === "KeyboardShareUnavailable")
            return yield* new KeyboardShareUnavailable();
        }),
      "share.kick": ({ guestId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const result = yield* ShareRepo.kick(current.id, guestId);
          if (result._tag === "SessionNotFound")
            return yield* new SessionNotFound({ sessionId: result.sessionId });
          if (result._tag === "GuestNotFound")
            return yield* new GuestNotFound();
        }),
      "share.takeBackInput": ({ sessionId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const result = yield* ShareRepo.takeBackInput(current.id, sessionId);
          if (result._tag === "SessionNotFound")
            return yield* new SessionNotFound({ sessionId });
        }),
    });
  }),
);

const sameGuestView = (a: ShareGuestView, b: ShareGuestView) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Как `watch`: тот же канал доносит до гостя и `revoke`, и `kick`. Исчезнувшая строка
 * гостя — невозможный путь (удаляются только каскадом с сессией), поэтому `die`.
 */
const watchGuest = (
  guestId: string,
  sessionId: string,
): Stream.Stream<ShareGuestView, never, Db | SessionEvents> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const events = yield* SessionEvents;
      const subscription = yield* events.subscribe;
      const read = Effect.gen(function* () {
        const now = yield* DateTime.nowAsDate;
        const view = yield* ShareRepo.guestView(guestId, now);
        if (view === undefined)
          return yield* Effect.die(
            new Error(`share.watchGuest: guest ${guestId} vanished`),
          );
        return view;
      });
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
      ).pipe(Stream.changesWith(sameGuestView));
    }),
  );

export const ShareGuestRpcHandlers = ShareGuestRpcs.toLayer(
  Effect.gen(function* () {
    const events = yield* SessionEvents;
    return ShareGuestRpcs.of({
      "share.watchGuest": () =>
        Stream.unwrap(
          CurrentGuest.use((guest) =>
            Effect.succeed(watchGuest(guest.guestId, guest.sessionId)),
          ),
        ).pipe(Stream.provideService(SessionEvents, events)),
      "share.guestHeartbeat": ({ inputAgeMs }) =>
        Effect.gen(function* () {
          const guest = yield* CurrentGuest;
          const now = yield* DateTime.nowAsDate;
          yield* ShareRepo.guestHeartbeat(
            guest.guestId,
            clampInputAge(inputAgeMs, maxInputAgeMs),
            now,
          );
        }),
    });
  }),
);
