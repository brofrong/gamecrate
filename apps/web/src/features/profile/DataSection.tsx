import type { DeletionConfirm } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { useState } from "react";
import { Panel, PanelTitle } from "@/shared/shell/Panel";
import { Button } from "@/shared/ui/button";
import { DeleteAccountDialog } from "./DeleteAccountDialog";
import { deletionFailure } from "./deletionFailure";
import { requestDeletionAtom } from "./rpc";

const STORED = [
  "имя, почту и привязанные аккаунты",
  "облачные сохранения игр",
  "историю игр, ачивки и отзывы",
  "тариф и остаток часов",
] as const;

export function DataSection() {
  const request = useAtomSet(requestDeletionAtom, { mode: "promiseExit" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<DeletionConfirm | null>(null);

  const start = async () => {
    setPending(true);
    setError(null);
    const exit = await request({ payload: undefined });
    setPending(false);
    if (Exit.isSuccess(exit)) setConfirm(exit.value);
    else setError(deletionFailure(exit.cause).text);
  };

  return (
    <>
      <Panel>
        <PanelTitle title="Что мы храним" />
        <ul className="list-disc pl-5 text-sm leading-relaxed text-[#cfd3e6]">
          {STORED.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </Panel>
      <Panel className="ring-1 ring-[#ff5d6e]/25 ring-inset">
        <PanelTitle
          title="Удалить аккаунт"
          hint="Сотрём всё из списка выше. Вернуть будет нельзя. Ваши аккаунты Steam и Epic это не затронет."
        />
        <Button
          size="sm"
          disabled={pending}
          onClick={() => void start()}
          className="self-start bg-[#3a1b22] text-[#ff9aa6] hover:bg-[#4a222b]"
        >
          Удалить аккаунт и данные
        </Button>
        {error !== null && (
          <p role="alert" className="text-[13px] text-[#ff9aa6]">
            {error}
          </p>
        )}
      </Panel>
      {confirm !== null && (
        <DeleteAccountDialog
          confirm={confirm}
          onClose={() => setConfirm(null)}
        />
      )}
    </>
  );
}
