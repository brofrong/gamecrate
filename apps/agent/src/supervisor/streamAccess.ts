// Доступ к защищённому стриму: таблицы токенов Selkies сессии.
import { Effect, Option, Redacted } from "effect";
import { LogSink } from "../logs/LogSink";
import { postTokens, selkiesTokenTable } from "../StreamAccess";
import {
  ACCESS_REPOST_INTERVAL,
  failReasons,
  READY_POLL,
  READY_TIMEOUT,
  streamAccessApplyFailedReason,
  streamAccessUnknownReason,
} from "./constants";
import type { SupervisorBase } from "./deps";
import { Abort, type Session, type SessionCommand } from "./session";

export const makeStreamAccess = ({
  sessions,
  emit,
  upstreamFor,
}: Pick<SupervisorBase, "sessions" | "emit" | "upstreamFor">) => {
  /**
   * Защищённая сессия (`session.access` — свежий запуск с токеном владельца,
   * задача 4): отдать Selkies таблицу «только владелец» главным ключом,
   * повторяя каждые `READY_POLL`, пока она не ответит 2xx. Без `access` —
   * нечего слать (ни свежего не защищённого запуска, ни усыновлённой сессии:
   * там таблица Selkies уже есть и не наша — POST не шлём).
   *
   * Каждая попытка — под замком сессии (`accessLock`, ревью задачи 5,
   * Important #1) и читает `session.access` заново внутри него, а не одну
   * таблицу, захваченную перед циклом: иначе успевшая внутри повторов
   * `SetStreamAccess` отдаёт Selkies гостей, а следующая попытка этой
   * функции затирает их назад устаревшей таблицей «только владелец».
   */
  const postOwnerTable = (session: Session) =>
    Effect.gen(function* () {
      if (session.access === undefined || session.masterToken === undefined)
        return;
      const masterToken = session.masterToken;
      const base = upstreamFor(session.sessionId);
      while (
        yield* Effect.gen(function* () {
          const table = selkiesTokenTable(session.access?.tokens ?? []);
          return yield* postTokens(base, masterToken, table).pipe(
            Effect.as(false),
            Effect.catchTag("StreamAccessError", (error) =>
              Effect.logWarning(
                "Posting the owner token table to Selkies failed, retrying",
                { sessionId: session.sessionId, status: error.status },
              ).pipe(Effect.as(true)),
            ),
          );
        }).pipe(session.accessLock.withPermit)
      )
        yield* Effect.sleep(READY_POLL);
    }).pipe(
      Effect.timeoutOrElse({
        duration: READY_TIMEOUT,
        orElse: () =>
          Effect.fail(new Abort({ reason: failReasons.streamAccess })),
      }),
    );

  /**
   * Применить `SetStreamAccess` под замком сессии (`accessLock`, ревью
   * задачи 5, Important #1/#2): версия устарела — ещё раз проверяем прямо
   * внутри замка (а не только до него, в {@link setStreamAccess}) —
   * пока эта команда ждала захвата замка, его мог опередить и уже применить
   * более новый `SetStreamAccess` или подоспевший повтор; тогда тихо
   * пропускаем (`false`), не трогая уже применённое состояние и не слав
   * Selkies устаревшую таблицу. Иначе — маскируем токены гостей (`addSecret`
   * на все из свежей таблицы — дедуплицирует сам `LogSink`, `removeSecret` на
   * выбывшие из прежней), фиксируем `session.access` и отдаём таблицу Selkies
   * главным ключом; возвращаем `true` — вызывающий отчитается `Applied`.
   */
  const applyStreamAccess = (
    session: Session,
    command: Extract<SessionCommand, { _tag: "SetStreamAccess" }>,
    masterToken: string,
  ) =>
    Effect.gen(function* () {
      if (
        session.access !== undefined &&
        command.version < session.access.version
      )
        return false;
      const previousTokens = session.access?.tokens ?? [];
      const nextValues = new Set(
        command.tokens.map((entry) => Redacted.value(entry.token)),
      );
      const sink = yield* Effect.serviceOption(LogSink);
      if (Option.isSome(sink)) {
        for (const entry of command.tokens)
          sink.value.addSecret(Redacted.value(entry.token));
        for (const entry of previousTokens)
          if (!nextValues.has(Redacted.value(entry.token)))
            sink.value.removeSecret(Redacted.value(entry.token));
      }
      session.access = { version: command.version, tokens: command.tokens };
      const base = upstreamFor(session.sessionId);
      const table = selkiesTokenTable(command.tokens);
      yield* postTokens(base, masterToken, table);
      return true;
    }).pipe(session.accessLock.withPermit);

  /**
   * `SetStreamAccess` (задача 5): обновить таблицу токенов защищённой сессии
   * у Selkies. Неизвестная агенту сессия или сессия без защищённого стрима
   * (`masterToken` не заведён) — POST нечем и кому слать, сразу
   * `StreamAccessFailed`. Версия старше уже применённой — старая команда из
   * гонки двух команд оркестратора в полёте: молча игнорируем (без отчёта,
   * без POST) — это только недорогая отсечка до захвата замка, авторитетная
   * проверка той же версии — внутри {@link applyStreamAccess}.
   *
   * Применение (маскировка токенов, POST) форкается в `session.scope`
   * (ревью задачи 5, Important #2) — иначе `postTokens` (до
   * `POST_TOKENS_TIMEOUT` = 5 с) держит на себе весь поток команд агента
   * (`OrchestratorLink` разбирает команды по очереди один за другим), и
   * зависшая или ещё не поднявшаяся Selkies одной сессии откладывает
   * `OpenTunnel`/`StopSession` всех остальных. `handle` возвращается сразу
   * после форка, не ждя ответа Selkies; `Applied`/`Failed` отчитывается уже
   * из форкнутого fiber.
   */
  const setStreamAccess = (
    command: Extract<SessionCommand, { _tag: "SetStreamAccess" }>,
  ) =>
    Effect.gen(function* () {
      const session = sessions.get(command.sessionId);
      if (session === undefined || session.masterToken === undefined) {
        yield* emit({
          _tag: "StreamAccessFailed",
          sessionId: command.sessionId,
          version: command.version,
          reason: streamAccessUnknownReason,
        });
        return;
      }
      if (
        session.access !== undefined &&
        command.version < session.access.version
      )
        return;
      const masterToken = session.masterToken;
      yield* Effect.forkIn(
        applyStreamAccess(session, command, masterToken).pipe(
          Effect.andThen((applied) =>
            applied
              ? emit({
                  _tag: "StreamAccessApplied",
                  sessionId: command.sessionId,
                  version: command.version,
                })
              : Effect.void,
          ),
          Effect.catchTag("StreamAccessError", (error) =>
            Effect.logWarning(
              "Applying the stream access table to Selkies failed",
              {
                sessionId: command.sessionId,
                version: command.version,
                status: error.status,
              },
            ).pipe(
              Effect.andThen(
                emit({
                  _tag: "StreamAccessFailed",
                  sessionId: command.sessionId,
                  version: command.version,
                  reason: streamAccessApplyFailedReason,
                }),
              ),
            ),
          ),
        ),
        session.scope,
      );
    });

  /**
   * Фоновый повтор последней известной таблицы токенов (задача 5): fiber
   * форкается в `session.scope` после `StreamReady` защищённой сессии
   * (`lifecycle`) — умирает вместе с сессией. Нет известной таблицы (сессия
   * подхвачена после перезапуска агента, `adoptRunning`, и `SetStreamAccess`
   * ещё не пришла) — просто ждём следующего тика, POST не шлём: агент не
   * знает, какую таблицу Selkies уже выдал.
   *
   * Проверка `session.access` и сам POST — под замком сессии (`accessLock`,
   * ревью задачи 5, Important #1), чтобы не разъехаться по времени с
   * `setStreamAccess`/`postOwnerTable`: таблица для POST читается заново
   * прямо внутри замка, а не захватывается раньше него.
   */
  const repostAccess = (session: Session) =>
    Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(ACCESS_REPOST_INTERVAL);
        yield* Effect.gen(function* () {
          if (session.access === undefined || session.masterToken === undefined)
            return;
          const masterToken = session.masterToken;
          const base = upstreamFor(session.sessionId);
          const table = selkiesTokenTable(session.access.tokens);
          yield* postTokens(base, masterToken, table).pipe(
            Effect.catchTag("StreamAccessError", (error) =>
              Effect.logWarning(
                "Reposting the stream access table to Selkies failed",
                { sessionId: session.sessionId, status: error.status },
              ),
            ),
          );
        }).pipe(session.accessLock.withPermit);
      }
    });

  return { postOwnerTable, applyStreamAccess, setStreamAccess, repostAccess };
};

export type StreamAccess = ReturnType<typeof makeStreamAccess>;
