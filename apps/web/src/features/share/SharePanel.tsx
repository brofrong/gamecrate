// Права гостей: ⌨️ клавиатура — у нескольких сразу, 🖱 мышь — только у одного и подразумевает
// клавиатуру; «Вернуть себе» забирает только мышь. Раздел в RPC не ходит — всё через
// `ShareController` (`useShare`).
import { type ShareGuestRow, type ShareOwnerView } from "@cg/rpc";
import { Check, Link2, LoaderCircle, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import { GAMEPAD_SLOTS, guestRights, unavailableText } from "./guestRights";
import { linkOf, useCopyLink } from "./useCopyLink";
import type { ShareController } from "./useShare";

const note = "text-xs text-muted-foreground";

/** `disabled` — видна, но не нажимается (с подсказкой). */
function RightButton({
  label,
  pressed,
  disabled = false,
  title,
  spinning,
  onClick,
  children,
}: {
  label: string;
  pressed: boolean;
  disabled?: boolean;
  title?: string;
  spinning: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    // `aria-disabled`, а не `disabled`: у неактивной кнопки подсказка `title` видна во всех браузерах.
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={disabled || undefined}
      title={title ?? label}
      onClick={disabled ? undefined : onClick}
      className={cn(
        "relative inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-0.5 rounded-md px-1 text-xs font-medium transition-colors [&_svg]:size-3.5",
        pressed
          ? "bg-brand-cyan/20 text-brand-cyan ring-1 ring-brand-cyan/50"
          : "text-muted-foreground hover:bg-white/5 hover:text-foreground",
        disabled &&
          "cursor-not-allowed opacity-40 hover:bg-transparent hover:text-muted-foreground",
      )}
    >
      {children}
      {spinning && (
        <span
          aria-label="Применяется"
          className="absolute -top-1 -right-1 rounded-full bg-popover"
        >
          <LoaderCircle className="size-3! animate-spin" />
        </span>
      )}
    </button>
  );
}

function GuestRow({
  guest,
  padsFull,
  keyboardShare,
  spinning,
  onRight,
  onKick,
}: {
  guest: ShareGuestRow;
  /** Все места на геймпаде заняты другими. */
  padsFull: boolean;
  keyboardShare: ShareOwnerView["keyboardShare"];
  spinning: string | null;
  onRight: (
    kind: string,
    gamepad: boolean,
    keyboard: boolean,
    mouse: boolean,
  ) => void;
  onKick: () => void;
}) {
  return (
    <li
      aria-label={guest.name}
      className={cn("flex items-center gap-1.5", !guest.online && "opacity-50")}
    >
      <span
        aria-label={guest.online ? "онлайн" : "не на связи"}
        className={cn(
          "w-3 shrink-0 text-center text-xs",
          guest.online ? "text-brand-cyan" : "text-muted-foreground",
        )}
      >
        {guest.online ? "●" : "○"}
      </span>
      <span className="min-w-0 flex-1 truncate" title={guest.name}>
        {guest.name}
      </span>
      {guestRights(guest, padsFull, keyboardShare).map(
        ({ kind, label, icon: Icon, pressed, disabled, reason, next }) => (
          <RightButton
            key={kind}
            label={label}
            pressed={pressed}
            disabled={disabled}
            {...(reason !== undefined ? { title: reason } : {})}
            spinning={spinning === kind}
            onClick={() => {
              if (kind !== "watch" || !pressed) onRight(kind, ...next);
            }}
          >
            <Icon />
            {kind === "gamepad" && guest.slot !== null && (
              <span>{guest.slot}</span>
            )}
          </RightButton>
        ),
      )}
      <button
        type="button"
        aria-label={`Отключить ${guest.name}`}
        title={`Отключить ${guest.name}`}
        onClick={onKick}
        className="ml-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </li>
  );
}

function CopyLinkButton({
  code,
  create,
}: {
  code: string | null;
  create: ShareController["create"];
}) {
  const { copied, busy, manual, field, copy } = useCopyLink(code, create);
  return (
    <div className="grid gap-2">
      <Button
        variant="secondary"
        className="w-full"
        disabled={busy}
        onClick={() => void copy()}
      >
        {copied ? (
          <span
            key="copied"
            className="inline-flex items-center gap-2 animate-in fade-in-0 zoom-in-90 duration-200"
          >
            <span className="inline-flex size-5 items-center justify-center rounded-full bg-brand-cyan/20 text-brand-cyan animate-in zoom-in-50 duration-300">
              <Check className="size-3.5" strokeWidth={3} />
            </span>
            Скопировано
          </span>
        ) : (
          <span
            key="copy"
            className="inline-flex items-center gap-2 animate-in fade-in-0 duration-200"
          >
            {busy ? <LoaderCircle className="animate-spin" /> : <Link2 />}
            Скопировать ссылку
          </span>
        )}
      </Button>
      {manual > 0 && code !== null && (
        <input
          ref={field}
          readOnly
          value={linkOf(code)}
          aria-label="Ссылка"
          onFocus={(event) => event.currentTarget.select()}
          className="h-8 min-w-0 rounded-md border bg-transparent px-2 font-mono text-xs"
        />
      )}
    </div>
  );
}

export function SharePanel({ share }: { share: ShareController }) {
  // `<id гостя>:<вид>` — на ней спиннер, пока `pending`. Снялся `pending` — забываем: иначе
  // следующий (выгон, «Вернуть себе») крутил бы спиннер на давно отжатой иконке.
  const [pressed, setPressed] = useState<string | null>(null);
  const pending = share.view?.pending ?? false;
  useEffect(() => {
    if (!pending) setPressed(null);
  }, [pending]);
  const { view } = share;
  if (view === null) return null;

  if (!view.canShare) {
    return (
      <p className={note}>
        {unavailableText[view.unavailable ?? "old_session"]}
      </p>
    );
  }

  const guests = view.guests;
  const online = guests.filter((guest) => guest.online).length;
  const padsTaken = guests.filter((guest) => guest.slot !== null).length;
  const mouseHolder = guests.find((guest) => guest.mouse);
  const mouseHolderLabel =
    view.keyboardShare === "old_server" ? "Клавиатура и мышь" : "Мышь";
  const sharingKeyboard =
    view.keyboardShare === "ok" &&
    guests.some((guest) => guest.keyboard || guest.mouse);

  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <CopyLinkButton code={view.code} create={share.create} />
        <p className={note}>
          Отправьте ссылку другу: он сможет смотреть или играть вместе с вами,
          регистрация не нужна.
        </p>
      </div>

      {guests.length > 0 && (
        <div className="grid gap-1.5">
          <span className={note}>Гости · {online}</span>
          <ul className="grid gap-1">
            {guests.map((guest) => {
              const mine = (kind: string) => `${guest.id}:${kind}`;
              const spinning =
                view.pending && pressed?.startsWith(`${guest.id}:`)
                  ? pressed.slice(guest.id.length + 1)
                  : null;
              return (
                <GuestRow
                  key={guest.id}
                  guest={guest}
                  padsFull={padsTaken >= GAMEPAD_SLOTS}
                  keyboardShare={view.keyboardShare}
                  spinning={spinning}
                  onRight={(kind, gamepad, keyboard, mouse) => {
                    setPressed(mine(kind));
                    share.setGuest(guest.id, gamepad, keyboard, mouse);
                  }}
                  onKick={() => {
                    setPressed(null);
                    share.kick(guest.id);
                  }}
                />
              );
            })}
          </ul>
          {sharingKeyboard && (
            <p className={note}>
              Клавиатура общая: договоритесь, кто на каких клавишах — например,
              WASD и стрелки.
            </p>
          )}
        </div>
      )}

      {mouseHolder !== undefined && (
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 text-xs">
            {mouseHolderLabel} у гостя {mouseHolder.name}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => {
              setPressed(null);
              share.takeBack();
            }}
          >
            Вернуть себе
          </Button>
        </div>
      )}
    </div>
  );
}
