// Окна сессии для меню на сайте: вопрос агенту и его ответ с тем же `requestId`. В базу список
// не пишем — он живёт секунды и нужен только открытому меню.
import { type SessionWindow, WINDOWS_CAPABILITY } from "@cg/rpc";
import { Effect, PubSub } from "effect";
import type { AgentHubShape } from "./AgentHub";

/** Больше, чем переключение и список у агента вместе (по 5 с), и меньше ожидания api (15 с). */
export const WINDOWS_ANSWER_TIMEOUT = "12 seconds";

/** `null` — агент старый, отключён, не ответил или не смог получить список. */
export const askWindows = (
  hub: Pick<AgentHubShape, "info" | "send" | "subscribe">,
  workerId: string,
  sessionId: string,
  focus?: string,
): Effect.Effect<ReadonlyArray<SessionWindow> | null> =>
  Effect.gen(function* () {
    if (!(hub.info(workerId)?.capabilities ?? []).includes(WINDOWS_CAPABILITY))
      return null;
    // Подписка — до команды: иначе быстрый ответ прошёл бы мимо.
    const events = yield* hub.subscribe;
    const requestId = crypto.randomUUID();
    const sent = yield* hub.send(workerId, {
      _tag: "SessionWindows",
      requestId,
      sessionId,
      ...(focus !== undefined && { focus }),
    });
    if (!sent) return null;
    while (true) {
      const event = yield* PubSub.take(events);
      if (event._tag === "Disconnected" && event.workerId === workerId)
        return null;
      if (
        event._tag === "Report" &&
        event.workerId === workerId &&
        event.report._tag === "SessionWindows" &&
        event.report.requestId === requestId
      )
        return event.report.windows;
    }
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: WINDOWS_ANSWER_TIMEOUT,
      orElse: () => Effect.succeed(null),
    }),
  );
