import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { stopSessionAtom } from "@/features/session/rpc";
import { errorTag } from "@/shared/rpc";

export type StopCall = (args: {
  payload: { sessionId: string };
}) => Promise<Exit.Exit<void, { readonly _tag: string }>>;

/** `SessionNotFound` — сессия уже закончилась, не ошибка. Возвращает «остановка принята». */
export async function stopSession(
  sessionId: string,
  stop: StopCall,
): Promise<boolean> {
  const exit = await stop({ payload: { sessionId } });
  if (Exit.isSuccess(exit)) return true;
  const tag = errorTag(exit.cause);
  if (tag === "SessionNotFound") return true;
  if (tag === "Unauthorized") {
    window.location.assign("/");
    return false;
  }
  toast.error("Не удалось завершить игру. Попробуйте ещё раз.");
  return false;
}

/** `stopping` держится и после ответа: «завершается…» приносит поток сессии, чуть позже. */
export function useStopSession() {
  const send = useAtomSet(stopSessionAtom, { mode: "promiseExit" });
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const stop = useCallback(
    (sessionId: string) => {
      setStoppingId(sessionId);
      void stopSession(sessionId, send).then((accepted) => {
        if (!accepted) setStoppingId(null);
      });
    },
    [send],
  );
  return { stoppingId, stop };
}
