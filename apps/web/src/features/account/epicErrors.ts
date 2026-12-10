// Общие для `/profile` и панели Epic Games на `/app`.
import { Exit } from "effect";
import { toast } from "sonner";
import { errorTag } from "@/shared/rpc";

const epicErrorMessage = (
  tag: string | undefined,
  fallback: string,
): string => {
  if (tag === "EpicNotLinked") return "Epic Games не подключён";
  if (tag === "EpicDisabled") return "Магазин Epic Games выключен";
  return fallback;
};

export const reportEpicFailure = <A>(
  exit: Exit.Exit<A, { readonly _tag: string }>,
  fallback: string,
): void => {
  if (Exit.isFailure(exit)) {
    toast.error(epicErrorMessage(errorTag(exit.cause), fallback));
  }
};
