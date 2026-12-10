// Таблица доступа к стриму Selkies (владелец и гости). Старому агенту без
// `STREAM_ACCESS_CAPABILITY` ничего не шлём: он и так игнорирует `StartSession.streamToken`.
// `StreamAccessListener` по триггеру на `sessions.access_version` синхронизирует сессию сразу,
// не дожидаясь тика `SessionRunner`.
import { Db } from "@cg/db";
import { STREAM_ACCESS_CAPABILITY, type StreamAccessEntry } from "@cg/rpc";
import {
  Cause,
  Deferred,
  Effect,
  Layer,
  Queue,
  Redacted,
  Schedule,
} from "effect";
import { AgentHub } from "../agents/AgentHub";
import * as SessionRepo from "./SessionRepo";

/** Канал `pg_notify`, которым триггер на `sessions` сообщает о смене `access_version`. */
export const sessionAccessChangedChannel = "session_access_changed";

/**
 * Владелец — `controller`, слот 1; `mkControl` у него, только пока мышь не у гостя
 * (`session_guests_mk_idx` даёт её не больше чем одному гостю); `kbControl` всегда `true` —
 * клавиатура делится, а не отбирается. Гости — только при действующей ссылке (`shareActive`);
 * отзыв на стороне Selkies применяется следующим `POST /api/tokens`. Гостевой `kbControl` —
 * `kbControl || mkControl`: мышь подразумевает клавиатуру. Выгнанных `pendingAccess` не вернёт.
 */
export const accessTable = (
  owner: { readonly streamToken: string },
  guests: ReadonlyArray<{
    readonly streamToken: string;
    readonly slot: number | null;
    readonly mkControl: boolean;
    readonly kbControl: boolean;
  }>,
  shareActive: boolean,
): ReadonlyArray<StreamAccessEntry> => {
  const ownerEntry: StreamAccessEntry = {
    token: Redacted.make(owner.streamToken),
    role: "controller",
    slot: 1,
    mkControl: !guests.some((guest) => guest.mkControl),
    kbControl: true,
  };
  if (!shareActive) return [ownerEntry];
  return [
    ownerEntry,
    ...guests.map((guest): StreamAccessEntry => ({
      token: Redacted.make(guest.streamToken),
      role: "viewer",
      slot: guest.slot,
      mkControl: guest.mkControl,
      kbControl: guest.kbControl || guest.mkControl,
    })),
  ];
};

/**
 * `sessionId` — только эта сессия (слушатель), без него — все (тик). Агент не подключён или
 * старый (без `STREAM_ACCESS_CAPABILITY`) — не шлём: `access_applied_version` остаётся прежним,
 * и попытка повторится на следующем тике или уведомлении (например, после обновления агента).
 */
export const syncAccess = (
  sessionId?: string,
): Effect.Effect<void, never, Db | AgentHub> =>
  Effect.gen(function* () {
    const hub = yield* AgentHub;
    const pending = yield* SessionRepo.pendingAccess(sessionId);
    for (const access of pending) {
      const info = hub.info(access.workerId);
      if (info === undefined) continue;
      if (!(info.capabilities ?? []).includes(STREAM_ACCESS_CAPABILITY))
        continue;
      const tokens = accessTable(
        { streamToken: access.streamToken },
        access.guests,
        access.shareActive,
      );
      const sent = yield* hub.send(access.workerId, {
        _tag: "SetStreamAccess",
        sessionId: access.sessionId,
        version: access.version,
        tokens: [...tokens],
      });
      if (!sent)
        yield* Effect.logWarning(
          "SetStreamAccess not delivered, agent not connected",
          { sessionId: access.sessionId, workerId: access.workerId },
        );
    }
  });

/**
 * Сбой одного уведомления не должен ронять цикл прослушивания: ошибки БД в `pendingAccess` —
 * дефекты (`orDie`), их не видят `retry`/`tapError` вокруг `listen`. Поэтому `catchCause` здесь;
 * чистое прерывание пробрасываем.
 */
const syncAccessSafely = (sessionId: string) =>
  syncAccess(sessionId).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logError("Stream access sync failed for notification", {
            sessionId,
            cause: Cause.pretty(cause),
          }),
    ),
  );

/**
 * `LISTEN` в своём соединении (как `apps/api/src/session/SessionEvents.ts`), обрыв — повтор раз
 * в 1 с. `syncAccess` зовётся прямо из цикла, чтобы команда агенту не ждала тика `SessionRunner`.
 */
export class StreamAccessListener {
  static readonly layer: Layer.Layer<never, never, Db | AgentHub> =
    Layer.effectDiscard(
      Effect.gen(function* () {
        const db = yield* Db;
        const listening = yield* Deferred.make<void>();

        const listen = Effect.gen(function* () {
          const notifications = yield* db.$client.listen(
            sessionAccessChangedChannel,
          );
          yield* Deferred.succeed(listening, undefined);
          while (true) {
            const { payload } = yield* Queue.take(notifications);
            yield* syncAccessSafely(payload);
          }
        }).pipe(
          // Свой scope: соединение LISTEN освобождается до следующей попытки.
          Effect.scoped,
          Effect.tapError((error) =>
            Effect.logWarning(
              `LISTEN ${sessionAccessChangedChannel} failed, retrying`,
              error,
            ),
          ),
          Effect.retry(Schedule.spaced("1 second")),
        );
        yield* Effect.forkScoped(listen);
        yield* Deferred.await(listening).pipe(
          Effect.timeoutOrElse({
            duration: "5 seconds",
            orElse: () =>
              Effect.logWarning(
                `LISTEN ${sessionAccessChangedChannel} is not ready yet`,
              ),
          }),
        );
      }),
    );
}
