import { type DeletionConfirm, deletionWord } from "@cg/rpc";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { signOut } from "@/features/auth";
import { meAtom } from "@/features/auth/rpc";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { deletionFailure } from "./deletionFailure";
import { deleteAccountAtom, requestDeletionAtom } from "./rpc";

export function DeleteAccountDialog({
  confirm,
  onClose,
}: {
  confirm: DeletionConfirm;
  onClose: () => void;
}) {
  const me = useAtomValue(meAtom);
  const remove = useAtomSet(deleteAccountAtom, { mode: "promiseExit" });
  const request = useAtomSet(requestDeletionAtom, { mode: "promiseExit" });
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  const byCode = confirm === "code";
  const email = AsyncResult.isSuccess(me) ? me.value.email : null;
  const ready = byCode
    ? value.length === 6
    : value.trim().toLowerCase() === deletionWord;

  const submit = async () => {
    setPending(true);
    setNote(null);
    const exit = await remove({ payload: { confirmation: value } });
    if (Exit.isSuccess(exit)) {
      // Входа на сервере уже нет, но cookie осталась — её стирает выход.
      await signOut();
      return;
    }
    setPending(false);
    const { reason, text } = deletionFailure(exit.cause);
    if (reason === "wrong" || reason === "expired") setValue("");
    setNote({ text, error: true });
  };

  const resend = async () => {
    setPending(true);
    setNote(null);
    const exit = await request({ payload: undefined });
    setPending(false);
    setNote(
      Exit.isSuccess(exit)
        ? {
            text: "Код отправлен. Если письма нет, проверьте спам",
            error: false,
          }
        : { text: deletionFailure(exit.cause).text, error: true },
    );
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent className="rounded-[20px] bg-[#191d27]">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !pending) void submit();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить аккаунт навсегда?</AlertDialogTitle>
            <AlertDialogDescription>
              Пропадут облачные сохранения, история и остаток часов.{" "}
              {byCode
                ? `Мы отправили код на ${email ?? "вашу почту"}.`
                : `Чтобы подтвердить, введите слово «${deletionWord}».`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-2">
            <input
              type="text"
              inputMode={byCode ? "numeric" : "text"}
              autoComplete={byCode ? "one-time-code" : "off"}
              aria-label={byCode ? "Код из письма" : "Слово для подтверждения"}
              placeholder={byCode ? "Код из письма" : deletionWord}
              autoFocus
              value={value}
              disabled={pending}
              onChange={(e) => {
                setNote(null);
                setValue(
                  byCode
                    ? e.target.value.replace(/\D/g, "").slice(0, 6)
                    : e.target.value,
                );
              }}
              className="h-10 rounded-[10px] border bg-[#0d0f14] px-3 text-sm outline-none focus-visible:border-ring"
            />
            {note !== null && (
              <p
                role={note.error ? "alert" : "status"}
                className={
                  note.error
                    ? "text-[13px] text-[#ff9aa6]"
                    : "text-[13px] text-[#8a90a8]"
                }
              >
                {note.text}
              </p>
            )}
            {byCode && (
              <button
                type="button"
                disabled={pending}
                onClick={() => void resend()}
                className="w-fit cursor-pointer text-[13px] text-[#a9afc6] underline underline-offset-4 hover:text-white disabled:opacity-50"
              >
                Отправить код ещё раз
              </button>
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Отмена</AlertDialogCancel>
            <Button
              type="submit"
              variant="destructive"
              disabled={!ready || pending}
            >
              {pending ? "Подождите…" : "Удалить навсегда"}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
