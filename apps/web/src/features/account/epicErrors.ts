// Тосты об ошибках Epic-вызовов (`epic.unlink`/`epic.refresh`) — общие для `/profile`
// и панели Epic Games на `/app`.
import { Exit } from "effect";
import { toast } from "sonner";
import { errorTag } from "@/shared/rpc";

/** Текст тоста по тегу ошибки Epic-вызова; иначе — короткое запасное сообщение. */
const epicErrorMessage = (tag: string | undefined, fallback: string): string => {
  if (tag === "EpicNotLinked") return "Epic Games не подключён";
  if (tag === "EpicDisabled") return "Магазин Epic Games выключен";
  return fallback;
};

/** Показывает тост об ошибке, если Epic-вызов (`unlink`/`refresh`) провалился. */
export const reportEpicFailure = <A,>(
  exit: Exit.Exit<A, { readonly _tag: string }>,
  fallback: string,
): void => {
  if (Exit.isFailure(exit)) {
    toast.error(epicErrorMessage(errorTag(exit.cause), fallback));
  }
};
