import type { SessionWindow } from "@cg/rpc";
import { Effect } from "effect";
import { commands } from "./commands";
import { WINDOWS_TIMEOUT } from "./constants";
import type { SupervisorBase } from "./deps";
import { CheckFailed, type Session, type SessionCommand } from "./session";

const MAX_WINDOWS = 30;
const MAX_TITLE = 120;

/** Вывод `cg-session-windows list`; непонятные строки пропускаются. */
export const parseWindows = (stdout: string): ReadonlyArray<SessionWindow> =>
  stdout
    .split("\n")
    .flatMap((line) => {
      const match = /^(\d{1,10})\t([01])\t(.*)$/.exec(line);
      if (match === null) return [];
      const [, id = "", active, title = ""] = match;
      return [
        {
          id,
          title: [...title].slice(0, MAX_TITLE).join(""),
          active: active === "1",
        },
      ];
    })
    .slice(0, MAX_WINDOWS);

export const makeWindows = ({
  docker,
  sessions,
  emit,
}: Pick<SupervisorBase, "docker" | "sessions" | "emit">) => {
  const list = (session: Session) =>
    docker
      .exec(session.name, commands.windows, { timeout: WINDOWS_TIMEOUT })
      .pipe(
        Effect.flatMap(({ exitCode, stdout }) =>
          exitCode === 0
            ? Effect.succeed(parseWindows(stdout))
            : Effect.fail(
                new CheckFailed({
                  message: `cg-session-windows list exited with ${exitCode}`,
                }),
              ),
        ),
      );

  /** Код 3 — окно уже закрылось: не сбой, игрок увидит свежий список. */
  const focus = (session: Session, id: string) =>
    docker
      .exec(session.name, commands.focusWindow(id), {
        timeout: WINDOWS_TIMEOUT,
      })
      .pipe(
        Effect.flatMap(({ exitCode }) =>
          exitCode === 0 || exitCode === 3
            ? Effect.void
            : Effect.fail(
                new CheckFailed({
                  message: `cg-session-windows focus exited with ${exitCode}`,
                }),
              ),
        ),
      );

  /** В фоне (`session.scope`): зависший X11 не держит команды других сессий. */
  const sessionWindows = (
    command: Extract<SessionCommand, { _tag: "SessionWindows" }>,
  ) =>
    Effect.gen(function* () {
      const answer = (windows: ReadonlyArray<SessionWindow> | null) =>
        emit({
          _tag: "SessionWindows",
          requestId: command.requestId,
          windows,
        });
      const session = sessions.get(command.sessionId);
      if (session === undefined || session.phase !== "ready")
        return yield* answer(null);
      const { focus: target } = command;
      yield* Effect.forkIn(
        (target === undefined ? Effect.void : focus(session, target)).pipe(
          Effect.andThen(list(session)),
          Effect.catchTag(["DockerError", "CheckFailed"], (error) =>
            Effect.logWarning("Session windows check failed", {
              sessionId: session.sessionId,
              error: error.message,
            }).pipe(Effect.as(null)),
          ),
          Effect.flatMap(answer),
        ),
        session.scope,
      );
    });

  return { sessionWindows };
};
