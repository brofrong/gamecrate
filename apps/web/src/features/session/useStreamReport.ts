import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { useCallback } from "react";
import { reportStreamAtom } from "@/features/session/rpc";
import type { ReportStream } from "./useStreamHealth";

export function useStreamReport(sessionId: string): ReportStream {
  const send = useAtomSet(reportStreamAtom, { mode: "promiseExit" });
  return useCallback(
    (points) =>
      send({ payload: { sessionId, points } }).then((exit) =>
        Exit.isSuccess(exit) ? exit.value : undefined,
      ),
    [send, sessionId],
  );
}
