// Подтверждение «Остановить» для сессии — общее для вкладок «Серверы» и «Сессии»,
// поэтому живёт у оболочки админки, а не в одной из вкладок.
import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  adminStopSessionArgs,
  adminStopSessionAtom,
} from "@/features/admin/rpc";

/** «Остановить» с подтверждением: `sessionId` — какую сессию спрашиваем, `null` — диалог закрыт. */
export function StopSessionDialog({
  sessionId,
  onClose,
}: {
  sessionId: string | null;
  onClose: () => void;
}) {
  const stop = useAtomSet(adminStopSessionAtom, { mode: "promiseExit" });

  const onConfirm = async () => {
    if (sessionId === null) return;
    const exit = await stop(adminStopSessionArgs(sessionId));
    if (Exit.isFailure(exit)) toast.error("Не удалось остановить сессию");
    else if (exit.value) toast.success("Сессия останавливается");
    else toast.error("Сессия не найдена");
  };

  return (
    <AlertDialog
      open={sessionId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Остановить сессию?</AlertDialogTitle>
          <AlertDialogDescription>
            Игра у игрока закроется, профиль сохранится.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Отмена</AlertDialogCancel>
          <AlertDialogAction onClick={() => void onConfirm()}>
            Остановить
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
