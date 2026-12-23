// Почту не показывает: её единственный владелец — `EmailSection`.
import { type CurrentUserShape, MAX_NAME_LENGTH } from "@cg/rpc";
import { useState } from "react";
import { authErrorMessage, updateName } from "@/features/auth";
import { displayName } from "@/shared/lib/accountDisplay";
import { formatMonthOf } from "@/shared/lib/formatTime";
import { PanelRow } from "@/shared/shell/Panel";
import { UserAvatar } from "@/shared/shell/UserAvatar";
import { Button } from "@/shared/ui/button";
import { fieldClassName } from "./field";

export function AccountSummary({
  user,
  memberSince,
  onChanged,
}: {
  user: CurrentUserShape;
  /** Ещё не загружено — строки нет. */
  memberSince?: string | undefined;
  onChanged: () => void;
}) {
  const [name, setName] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setName(null);
    setError(null);
  };

  const save = async (value: string) => {
    setPending(true);
    setError(null);
    const { error } = await updateName(value.trim());
    setPending(false);
    if (error !== null) {
      setError(authErrorMessage(error));
      return;
    }
    close();
    onChanged();
  };

  const avatar = (
    <UserAvatar user={user} className="size-14 shrink-0 text-[22px]" />
  );

  if (name !== null) {
    return (
      <PanelRow
        lead={avatar}
        title={
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void save(name);
            }}
          >
            <input
              type="text"
              aria-label="Имя"
              autoComplete="nickname"
              autoFocus
              maxLength={MAX_NAME_LENGTH}
              value={name}
              disabled={pending}
              onChange={(e) => {
                setError(null);
                setName(e.target.value);
              }}
              className={fieldClassName}
            />
            <Button
              type="submit"
              size="sm"
              className="h-9"
              disabled={pending || name.trim() === ""}
            >
              Сохранить
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9"
              onClick={close}
            >
              Отмена
            </Button>
          </form>
        }
        hint={
          error === null ? undefined : (
            <span role="alert" className="text-destructive">
              {error}
            </span>
          )
        }
      />
    );
  }

  return (
    <PanelRow
      lead={avatar}
      title={<span className="text-lg">{displayName(user)}</span>}
      hint={
        memberSince === undefined
          ? undefined
          : `с нами с ${formatMonthOf(memberSince)}`
      }
    >
      <Button
        variant="secondary"
        size="sm"
        aria-label="Изменить имя"
        onClick={() => setName(user.name)}
      >
        Изменить
      </Button>
    </PanelRow>
  );
}
