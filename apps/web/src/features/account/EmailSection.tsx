import { useState } from "react";
import type { CurrentUserShape } from "@cg/rpc";
import {
  confirmEmailChange,
  requestEmailChange,
  authErrorMessage,
} from "@/features/auth";
import { PanelRow } from "@/shared/shell/Panel";
import { Button } from "@/shared/ui/button";
import { fieldClassName } from "./field";

type Step =
  | { kind: "view" }
  | { kind: "email"; value: string }
  | { kind: "code"; email: string; otp: string };

export function EmailSection({
  user,
  onChanged,
}: {
  user: CurrentUserShape;
  onChanged: () => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "view" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestCode = async (email: string) => {
    setPending(true);
    setError(null);
    const { error } = await requestEmailChange(email);
    setPending(false);
    if (error) {
      setError(authErrorMessage(error.code ?? "UNKNOWN"));
      return;
    }
    setStep({ kind: "code", email, otp: "" });
  };

  const confirmCode = async (email: string, otp: string) => {
    setPending(true);
    setError(null);
    const { error } = await confirmEmailChange(email, otp);
    setPending(false);
    if (error) {
      setError(authErrorMessage(error.code ?? "UNKNOWN"));
      return;
    }
    setStep({ kind: "view" });
    onChanged();
  };

  const handleCodeChange = (email: string, value: string) => {
    const otp = value.replace(/\D/g, "").slice(0, 6);
    setError(null);
    setStep({ kind: "code", email, otp });
    if (otp.length === 6) void confirmCode(email, otp);
  };

  if (step.kind === "view") {
    const missing = user.email === null;
    return (
      <PanelRow title="Почта" hint={user.email ?? "Почта не добавлена"}>
        <Button
          variant="secondary"
          size="sm"
          aria-label={missing ? "Добавить почту" : "Сменить почту"}
          onClick={() => setStep({ kind: "email", value: "" })}
        >
          {missing ? "Добавить" : "Сменить"}
        </Button>
      </PanelRow>
    );
  }

  const cancel = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-9"
      onClick={() => {
        setError(null);
        setStep({ kind: "view" });
      }}
    >
      Отмена
    </Button>
  );
  const failure = error !== null && (
    <p role="alert" className="basis-full text-[13px] text-destructive">
      {error}
    </p>
  );

  if (step.kind === "email") {
    return (
      <PanelRow title="Почта" hint="Пришлём код на новый адрес">
        <form
          className="flex basis-full flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void requestCode(step.value);
          }}
        >
          <input
            type="email"
            placeholder="новая почта"
            aria-label="Новая почта"
            autoFocus
            value={step.value}
            disabled={pending}
            onChange={(e) => {
              setError(null);
              setStep({ kind: "email", value: e.target.value });
            }}
            className={fieldClassName}
          />
          <Button
            type="submit"
            size="sm"
            className="h-9"
            disabled={pending || step.value.trim().length === 0}
          >
            Отправить код
          </Button>
          {cancel}
          {failure}
        </form>
      </PanelRow>
    );
  }

  return (
    <PanelRow title="Почта" hint={`Код отправлен на ${step.email}`}>
      <div className="flex basis-full flex-wrap gap-2">
        <input
          type="text"
          inputMode="numeric"
          maxLength={6}
          autoComplete="one-time-code"
          aria-label="Код из письма"
          autoFocus
          disabled={pending}
          value={step.otp}
          onChange={(e) => handleCodeChange(step.email, e.target.value)}
          className="h-10 w-40 rounded-md border bg-background px-3 text-center font-mono text-lg tracking-[0.3em] outline-none focus-visible:border-ring"
        />
        {cancel}
        {failure}
      </div>
    </PanelRow>
  );
}
