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
  avatar,
  name,
  icon: Icon,
  role,
}: {
  avatar: ReactNode;
  name: string;
  icon: LucideIcon;
  role: string;
}) {
  return (
    <>
      {avatar}
      <span className="relative -mt-2.5 max-w-24 truncate rounded-md bg-white px-2.5 py-0.5 text-[13px] font-bold text-[#0f1218]">
        {name}
      </span>
      <span className="mt-1 flex items-center gap-1.5 text-[12.5px] whitespace-nowrap text-brand-muted">
        <Icon aria-hidden className="size-3.5" />
        {role}
      </span>
    </>
  );
}

const personBox = "flex w-26 flex-col items-center rounded-xl py-1.5";
const menuItem =
  "flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-white/5 [&_svg]:size-4 [&_svg]:shrink-0";

function Guest({
  guest,
  share,
  padsFull,
  container,
  onDone,
}: {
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
              personBox,
              "cursor-pointer transition-colors hover:bg-white/5 data-[state=open]:bg-white/5",
            )}
          >
            <Person
              avatar={
                <span
                  aria-hidden
                  className="flex size-[50px] items-center justify-center rounded-full text-xl font-bold text-[#0b0d16]"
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
  share,
  crowded,
  onCopied,
}: {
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
        className="flex h-[60px] cursor-pointer items-center gap-2.5 rounded-xl border-2 border-dashed border-white/25 px-5 text-sm font-semibold whitespace-nowrap transition-colors hover:border-white/45 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Icon aria-hidden className={cn("size-5", busy && "animate-spin")} />
        <span className={cn(crowded && "@max-md:hidden")}>{label}</span>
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
  owner,
  share,
  container,
  onDone,
}: {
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
    <div className="@container flex min-w-0 flex-1 items-center gap-4 pr-5">
      <ul
        aria-label="Кто в игре"
        className="flex min-w-0 items-center overflow-x-auto"
      >
        <li className={cn(personBox, "shrink-0")}>
          <Person
            avatar={<UserAvatar user={owner} className="size-[50px] text-xl" />}
            name="Ты"
            icon={Gamepad2}
            role="игрок 1"
          />
        </li>
        {share !== undefined &&
          guests.map((guest) => (
            <Guest
              key={guest.id}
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
          share={share}
          crowded={guests.length > 1}
          onCopied={onDone}
        />
      )}
    </div>
  );
}
