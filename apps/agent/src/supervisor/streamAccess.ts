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
   * Без `access` POST не шлём: у подхваченной сессии таблица в Selkies уже есть и не наша.
   * Каждая попытка читает `session.access` заново под `accessLock`: иначе
   * `SetStreamAccess`, успевшая между повторами, отдаст Selkies гостей, а следующая
   * попытка затрёт их устаревшей таблицей «только владелец».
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
   * Версию проверяем ещё раз внутри `accessLock`: пока команда ждала замка, более новая
   * `SetStreamAccess` могла уже примениться — тогда `false`, без POST устаревшей таблицы.
   * `addSecret` повторно безопасен: дубли отсекает `LogSink`.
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
   * Устаревшая версия — старая команда из гонки двух команд в полёте: молча игнорируем.
   * Здесь только дешёвая отсечка, авторитетная проверка — в {@link applyStreamAccess}.
   *
   * Применение форкается в `session.scope`: `OrchestratorLink` разбирает команды по
   * одной, и `postTokens` (до `POST_TOKENS_TIMEOUT`) зависшей Selkies задержал бы команды всех сессий.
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
   * Нет известной таблицы (подхваченная сессия до первой `SetStreamAccess`) — POST не
   * шлём: агент не знает, какую таблицу Selkies уже выдал. Таблица читается внутри
   * `accessLock`, чтобы не разъехаться с `setStreamAccess`/`postOwnerTable`.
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
