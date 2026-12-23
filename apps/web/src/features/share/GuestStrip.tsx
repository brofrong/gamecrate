// Нижняя полоса экрана игры: владелец, гости и «Позвать друга». Права гостя — по клику на него.
// В RPC не ходит — всё через `ShareController` (`useShare`).
import type { ShareGuestRow } from "@cg/rpc";
import {
  Check,
  Eye,
  Gamepad2,
  Keyboard,
  LoaderCircle,
  type LucideIcon,
  Mouse,
  UserPlus,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { UserAvatar } from "@/shared/shell/UserAvatar";
import { cn } from "@/shared/lib/utils";
import { GAMEPAD_SLOTS, guestRights, unavailableText } from "./guestRights";
import { linkOf, useCopyLink } from "./useCopyLink";
import type { ShareController } from "./useShare";

export type StripOwner = Parameters<typeof UserAvatar>[0]["user"];

const guestColors = ["#ffb27a", "#b9a2ff", "#7be0b0", "#ff9ec4", "#ffd166"];

/** У одного гостя цвет всегда тот же: порядок в списке меняется, id — нет. */
const guestColor = (id: string): string => {
  let sum = 0;
  for (const char of id) sum += char.charCodeAt(0);
  return guestColors[sum % guestColors.length] as string;
};

const roleOf = (guest: ShareGuestRow): readonly [LucideIcon, string] => {
  if (guest.slot !== null) return [Gamepad2, `игрок ${guest.slot}`];
  if (guest.mouse) return [Mouse, "мышь"];
  if (guest.keyboard) return [Keyboard, "клавиатура"];
  return [Eye, "смотрит"];
};

function Person({
  compact,
  avatar,
  name,
  icon: Icon,
  role,
}: {
  compact: boolean;
  avatar: ReactNode;
  name: string;
  icon: LucideIcon;
  role: string;
}) {
  return (
    <>
      {avatar}
      <span
        className={cn(
          "relative -mt-2.5 truncate rounded-md bg-white font-bold text-[#0f1218]",
          compact
            ? "max-w-[72px] px-2 text-xs"
            : "max-w-24 px-2.5 py-0.5 text-[13px]",
        )}
      >
        {name}
      </span>
      <span
        className={cn(
          "mt-1 flex items-center whitespace-nowrap text-brand-muted",
          compact ? "gap-1 text-[11px]" : "gap-1.5 text-[12.5px]",
        )}
      >
        <Icon aria-hidden className={compact ? "size-3" : "size-3.5"} />
        {role}
      </span>
    </>
  );
}

const personBox = (compact: boolean) =>
  cn(
    "flex flex-col items-center rounded-xl",
    compact ? "w-[78px] py-1" : "w-26 py-1.5",
  );
const menuItem =
  "flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-white/5 [&_svg]:size-4 [&_svg]:shrink-0";

function Guest({
  compact,
  guest,
  share,
  padsFull,
  container,
  onDone,
}: {
  compact: boolean;
  guest: ShareGuestRow;
  share: ShareController;
  padsFull: boolean;
  container: HTMLElement | null;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [icon, role] = roleOf(guest);
  const view = share.view;

  // Клик по игре уходит в iframe, и «клика мимо» Radix не видит — только потерю фокуса окном.
  useEffect(() => {
    if (!open) return;
    const onBlur = () => setOpen(false);
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [open]);

  if (view === null) return null;
  return (
    <li className={cn("shrink-0", !guest.online && "opacity-50")}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-keep-focus
            title={guest.online ? guest.name : `${guest.name} — не на связи`}
            className={cn(
              personBox(compact),
              "cursor-pointer transition-colors hover:bg-white/5 data-[state=open]:bg-white/5",
            )}
          >
            <Person
              compact={compact}
              avatar={
                <span
                  aria-hidden
                  className={cn(
                    "flex items-center justify-center rounded-full font-bold text-[#0b0d16]",
                    compact ? "size-10 text-lg" : "size-[50px] text-xl",
                  )}
                  style={{ background: guestColor(guest.id) }}
                >
                  {guest.name.slice(0, 1).toUpperCase()}
                </span>
              }
              name={guest.name}
              icon={icon}
              role={role}
            />
          </button>
        </PopoverTrigger>
        <PopoverContent
          container={container}
          side="top"
          align="start"
          sideOffset={8}
          data-keep-focus
          aria-label={`Права: ${guest.name}`}
          className="w-64 rounded-xl p-2"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onDone();
          }}
        >
          {guestRights(guest, padsFull, view.keyboardShare).map(
            ({ kind, label, icon: Icon, pressed, disabled, reason, next }) => (
              <button
                key={kind}
                type="button"
                aria-pressed={pressed}
                aria-disabled={disabled || undefined}
                title={reason}
                onClick={() => {
                  if (disabled || (kind === "watch" && pressed)) return;
                  share.setGuest(guest.id, ...next);
                }}
                className={cn(
                  menuItem,
                  pressed && "bg-brand-cyan/15 text-brand-cyan",
                  disabled && "cursor-not-allowed opacity-40",
                )}
              >
                <Icon aria-hidden />
                <span className="flex-1">{label}</span>
                {pressed &&
                  (view.pending ? (
                    <LoaderCircle
                      aria-label="Применяется"
                      className="animate-spin"
                    />
                  ) : (
                    <Check aria-hidden />
                  ))}
              </button>
            ),
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              share.kick(guest.id);
            }}
            className={menuItem}
          >
            <X aria-hidden />
            Отключить
          </button>
        </PopoverContent>
      </Popover>
    </li>
  );
}

function InviteButton({
  compact,
  share,
  crowded,
  onCopied,
}: {
  compact: boolean;
  share: ShareController;
  /** На узком экране — без подписи: место нужнее гостям. */
  crowded: boolean;
  onCopied: () => void;
}) {
  const { view } = share;
  const code = view?.code ?? null;
  const { copied, busy, manual, field, copy } = useCopyLink(code, share.create);
  if (view === null) return null;
  const Icon = busy ? LoaderCircle : copied ? Check : UserPlus;
  const label = copied ? "Ссылка скопирована" : "Позвать друга";
  return (
    <div className="flex shrink-0 flex-col gap-1.5">
      <button
        type="button"
        disabled={busy || !view.canShare}
        aria-label={label}
        title={
          view.canShare
            ? "Скопировать ссылку: друг сможет смотреть или играть вместе с вами, регистрация не нужна"
            : unavailableText[view.unavailable ?? "old_session"]
        }
        // Буфер доступен, только пока фокус на странице: игре отдаём его после копирования.
        data-keep-focus
        onClick={() =>
          void copy().then((done) => {
            if (done) onCopied();
          })
        }
        className={cn(
          "flex cursor-pointer items-center rounded-xl border-2 border-dashed border-white/25 font-semibold whitespace-nowrap transition-colors hover:border-white/45 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50",
          compact
            ? "h-14 w-[76px] flex-col justify-center gap-0.5 text-xs"
            : "h-[60px] gap-2.5 px-5 text-sm",
        )}
      >
        <Icon aria-hidden className={cn("size-5", busy && "animate-spin")} />
        {compact ? (
          <span>{copied ? "Готово" : "Позвать"}</span>
        ) : (
          <span className={cn(crowded && "@max-md:hidden")}>{label}</span>
        )}
      </button>
      {manual > 0 && code !== null && (
        <input
          ref={field}
          data-keep-focus
          readOnly
          value={linkOf(code)}
          aria-label="Ссылка"
          onFocus={(event) => event.currentTarget.select()}
          className="h-7 min-w-0 rounded-md border bg-transparent px-2 font-mono text-xs"
        />
      )}
    </div>
  );
}

export function GuestStrip({
  compact = false,
  owner,
  share,
  container,
  onDone,
}: {
  /** Телефон. */
  compact?: boolean;
  owner: StripOwner;
  /** Нет — только владелец. */
  share?: ShareController | undefined;
  /** Куда порталить права гостя. */
  container: HTMLElement | null;
  /** Окно прав закрыто или ссылка скопирована — вернуть фокус игре. */
  onDone: () => void;
}) {
  const guests = share?.view?.guests ?? [];
  const padsFull =
    guests.filter((guest) => guest.slot !== null).length >= GAMEPAD_SLOTS;
  return (
    <div
      className={cn(
        "@container flex min-w-0 items-center",
        compact ? "justify-between gap-2" : "flex-1 gap-4 pr-5",
      )}
    >
      <ul
        aria-label="Кто в игре"
        className="flex min-w-0 items-center overflow-x-auto"
      >
        <li className={cn(personBox(compact), "shrink-0")}>
          <Person
            compact={compact}
            avatar={
              <UserAvatar
                user={owner}
                className={compact ? "size-10 text-lg" : "size-[50px] text-xl"}
              />
            }
            name="Ты"
            icon={Gamepad2}
            role="игрок 1"
          />
        </li>
        {share !== undefined &&
          guests.map((guest) => (
            <Guest
              key={guest.id}
              compact={compact}
              guest={guest}
              share={share}
              padsFull={padsFull}
              container={container}
              onDone={onDone}
            />
          ))}
      </ul>
      {share !== undefined && (
        <InviteButton
          compact={compact}
          share={share}
          crowded={guests.length > 1}
          onCopied={onDone}
        />
      )}
    </div>
  );
}
