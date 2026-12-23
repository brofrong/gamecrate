import { useAtomSet } from "@effect/atom-react";
import { useCallback } from "react";
import { wantedAtom } from "@/features/achievements/rpc";

/** Игрок пошёл покупать игру; «В тренде» ли она и платная ли, решает сервер. */
export const useWanted = (): ((appId: number) => void) => {
  const send = useAtomSet(wantedAtom);
  return useCallback((appId) => send({ payload: { appId } }), [send]);
};
