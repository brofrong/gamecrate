import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { useState } from "react";
import { toast } from "sonner";
import { refreshLibraryArgs, refreshLibraryAtom } from "@/features/library/rpc";
import { errorTag } from "@/shared/rpc";

/** «Обновить библиотеку»: синхронизация со Steam и сообщение, если она не удалась. */
export function useRefreshLibrary() {
  const send = useAtomSet(refreshLibraryAtom, { mode: "promiseExit" });
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    const exit = await send(refreshLibraryArgs);
    setRefreshing(false);
    if (Exit.isSuccess(exit)) return;
    const tag = errorTag(exit.cause);
    if (tag === "SteamUnavailable") {
      toast.warning(
        "Steam сейчас недоступен, показываем сохранённую библиотеку",
      );
    } else if (tag === "Unauthorized") {
      window.location.assign("/");
    } else {
      toast.error("Не удалось обновить библиотеку");
    }
  };

  return { refreshing, refresh };
}
