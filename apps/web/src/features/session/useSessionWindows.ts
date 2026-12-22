import { useAtomSet } from "@effect/atom-react";
import type { SessionWindow } from "@cg/rpc";
import { Exit } from "effect";
import { useMemo } from "react";
import { focusWindowAtom, sessionWindowsAtom } from "@/features/session/rpc";

/** `null` — список получить не удалось. */
export type WindowsController = {
  readonly list: () => Promise<ReadonlyArray<SessionWindow> | null>;
  /** Вывести окно вперёд; возвращает список уже после переключения. */
  readonly focus: (
    windowId: string,
  ) => Promise<ReadonlyArray<SessionWindow> | null>;
};

export function useSessionWindows(sessionId: string): WindowsController {
  const list = useAtomSet(sessionWindowsAtom, { mode: "promiseExit" });
  const focus = useAtomSet(focusWindowAtom, { mode: "promiseExit" });
  return useMemo(
    () => ({
      list: () =>
        list({ payload: { sessionId } }).then((exit) =>
          Exit.isSuccess(exit) ? exit.value : null,
        ),
      focus: (windowId) =>
        focus({ payload: { sessionId, windowId } }).then((exit) =>
          Exit.isSuccess(exit) ? exit.value : null,
        ),
    }),
    [list, focus, sessionId],
  );
}
