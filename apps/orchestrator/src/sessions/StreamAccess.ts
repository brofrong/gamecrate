// Таблица доступа к стриму Selkies (спека «Ссылка на сессию», задача 6):
// `accessTable` — чистая функция, строящая ряды `SetStreamAccess.tokens` из
// владельца сессии и её гостей (`sessionGuests`, задача 2); `syncAccess`
// перечитывает ожидающие сессии (`SessionRepo.pendingAccess`) и шлёт команду
// только агентам со способностью `STREAM_ACCESS_CAPABILITY` (старый агент её
// не понимает — ничего не шлём, он и так игнорирует `StartSession.streamToken`);
// `StreamAccessListener` слушает `session_access_changed` (триггер на
// `sessions.access_version`) и вызывает `syncAccess` для изменившейся сессии
// немедленно, не дожидаясь тика `SessionRunner`.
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
 * Ряды таблицы доступа агенту (`SetStreamAccess.tokens`): владелец всегда
 * `controller`, слот 1, `mkControl` — `true`, только если ни один гость не
 * держит режим мыши/клавиатуры (`session_guests_mk_idx` не даёт держать его
 * больше чем одному гостю одновременно), `kbControl` — всегда `true` (его
 * клавиатура не делится, а не отключена). Гости входят в таблицу только при
 * действующей ссылке (`shareActive`) — её отзыв оставляет только владельца,
 * ничего не трогая на стороне Selkies до следующего `POST /api/tokens` с этой
 * таблицей. Гостевой `kbControl` в таблице — `kbControl || mkControl`:
 * режим мыши подразумевает клавиатуру (задача 1 «общая клавиатура»), даже
 * если сам флаг `kbControl` гостя не выставлен. Выгнанных гостей сюда
 * передавать не нужно — `SessionRepo.pendingAccess` их уже не возвращает.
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
 * Пересчитать и отправить таблицу доступа ожидающим сессиям
 * (`SessionRepo.pendingAccess`); `sessionId` — только эта сессия (слушатель),
 * без него — все (тик). Агент не подключён, или подключён без
 * `STREAM_ACCESS_CAPABILITY` (старый агент) — для этой сессии не шлём ничего:
 * `access_applied_version` останется прежним, и `syncAccess` попробует снова
 * на следующем тике/уведомлении (например, после обновления агента).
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
 * Один сбой обработки уведомления не должен ронять цикл прослушивания: сам
 * `syncAccess` ходит в БД через `SessionRepo.pendingAccess`, которая
 * схлопывает ошибки запроса в дефект (`Effect.orDie`, по соглашению файла) —
 * такой дефект не видят ни `Effect.retry`, ни `Effect.tapError` вокруг цикла
 * `listen` (они разбирают только типизированный канал ошибок). Поэтому ловим
 * здесь, на уровне одного уведомления, через `catchCause`: логируем с
 * `sessionId` и дефектом и продолжаем цикл; чистое прерывание (остановка
 * сервиса) пробрасываем дальше, не глотаем.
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
 * Слушатель `session_access_changed`: по образцу
 * `apps/api/src/session/SessionEvents.ts` — `LISTEN` в своём соединении,
 * обрыв — повтор раз в 1 с; в отличие от `SessionEvents` (там подписчики сами
 * перечитывают по PubSub), здесь `syncAccess(payload)` вызывается прямо из
 * цикла прослушивания — отправка команды агенту не ждёт следующего тика
 * `SessionRunner` (раз в 5 с). Обрыв самого LISTEN-соединения (`tapError` +
 * `retry` ниже) — это другой сбой: тут типизированная ошибка подключения, а
 * не дефект разбора одного уведомления, и для него повтор раз в 1 с работает
 * как и раньше.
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
