import type { SiteEvent } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { useCallback } from "react";
import { toast } from "sonner";
import { siteEventArgs, siteEventAtom } from "@/features/achievements/rpc";
import { SiteToast } from "./SiteToast";

const SHOW_MS = 8_000;

/** Говорит серверу, что игрок сделал на сайте. Ошибки молчат: гость тоже находит пасхалки. */
export const useSiteEvent = (): ((what: SiteEvent) => Promise<void>) => {
  const send = useAtomSet(siteEventAtom, { mode: "promiseExit" });
  return useCallback(
    async (what) => {
      const exit = await send(siteEventArgs(what));
      if (!Exit.isSuccess(exit) || !(exit.value > 0)) return;
      const count = exit.value;
      toast.custom(
        (id) => <SiteToast count={count} onOpen={() => toast.dismiss(id)} />,
        { duration: SHOW_MS },
      );
    },
    [send],
  );
};
