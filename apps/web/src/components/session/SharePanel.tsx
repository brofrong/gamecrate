// Раздел «Поделиться» в меню сессии (спека «Ссылка на сессию» §7): ссылка `/w/<код>` с
// «Копировать», гости с правами (👁 только смотреть / 🎮 геймпад с номером места / ⌨️🖱
// клавиатура и мышь), ✕ — выгнать, «Вернуть себе», «Отозвать ссылку». Пока агент не применил
// правку (`pending`), на только что нажатой иконке — маленький спиннер. Данные и действия —
// `ShareController` (`useShare`), сам раздел в RPC не ходит.
import { MAX_GUESTS_ONLINE, type ShareGuestRow } from "@cg/rpc";
import { Eye, Gamepad2, Keyboard, LoaderCircle, Mouse, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ShareController } from "./useShare";

/** Мест на геймпаде у гостей: 2–4 (первое — владельца). */
const GAMEPAD_SLOTS = 3;

/** Сколько держится «Скопировано» на кнопке. */
const COPIED_MS = 2_000;

const unavailableText = {
  old_session: "Для этой сессии недоступно: запустите игру заново",
  old_server: "Сервер ещё не обновлён",
} as const;

const note = "text-xs text-muted-foreground";

/** Иконка права в строке гостя: нажатая — подсвечена; `disabled` — видна, но не нажимается (с подсказкой). */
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
  spinning,
  onRight,
  onKick,
}: {
  guest: ShareGuestRow;
  /** Все места на геймпаде заняты другими. */
  padsFull: boolean;
  /** Спиннер на иконке: `"watch"`/`"gamepad"`/`"mk"` или `null`. */
  spinning: string | null;
  onRight: (kind: string, gamepad: boolean, mkControl: boolean) => void;
  onKick: () => void;
}) {
  const gamepad = guest.slot !== null;
  const watching = !gamepad && !guest.mkControl;
  const padLocked = !gamepad && padsFull;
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
      <RightButton
        label="Только смотреть"
        pressed={watching}
        spinning={spinning === "watch"}
        onClick={() => {
          if (!watching) onRight("watch", false, false);
        }}
      >
        <Eye />
      </RightButton>
      <RightButton
        label="Геймпад"
        pressed={gamepad}
        disabled={padLocked}
        {...(padLocked ? { title: "Все геймпады заняты" } : {})}
        spinning={spinning === "gamepad"}
        onClick={() => onRight("gamepad", !gamepad, guest.mkControl)}
      >
        <Gamepad2 />
        {guest.slot !== null && <span>{guest.slot}</span>}
      </RightButton>
      <RightButton
        label="Клавиатура и мышь"
        pressed={guest.mkControl}
        spinning={spinning === "mk"}
        onClick={() => onRight("mk", gamepad, !guest.mkControl)}
      >
        <Keyboard />
        <Mouse />
      </RightButton>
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

/** Ссылка гостя и «Копировать»; буфер обмена отказал или его нет — адрес в поле, выделен. */
function LinkRow({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  // Растёт с каждым отказом буфера: поле показано и выделяется заново на каждый клик.
  const [manual, setManual] = useState(0);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (manual > 0) field.current?.select();
  }, [manual]);

  const copy = async () => {
    try {
      // Нет `navigator.clipboard` (страница не по HTTPS) — TypeError, как и отказ.
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setManual((n) => n + 1);
    }
  };

  return (
    <div className="flex items-center gap-2">
      {manual > 0 ? (
        <input
          ref={field}
          readOnly
          value={link}
          aria-label="Ссылка"
          onFocus={(event) => event.currentTarget.select()}
          className="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 font-mono text-xs"
        />
      ) : (
        <span
          className="min-w-0 flex-1 truncate font-mono text-xs"
          title={link}
        >
          {link}
        </span>
      )}
      <Button
        size="sm"
        variant="secondary"
        className="shrink-0"
        onClick={() => void copy()}
      >
        {copied ? "Скопировано" : "Копировать"}
      </Button>
    </div>
  );
}

export function SharePanel({ share }: { share: ShareController }) {
  // Какую иконку нажали последней (`<id гостя>:<вид>`): на ней спиннер, пока `pending`.
  // Правка применилась (`pending` снялся) — забываем: иначе следующий `pending` (выгон,
  // «Вернуть себе») крутил бы спиннер на иконке, которую давно отжали.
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
  const mkHolder = guests.find((guest) => guest.mkControl);

  return (
    <div className="grid gap-3">
      {view.code === null ? (
        <div className="grid gap-2">
          <Button variant="secondary" className="w-full" onClick={share.create}>
            {share.revoked ? "Новая ссылка" : "Создать ссылку"}
          </Button>
          <p className={note}>
            Друзья смогут смотреть или играть вместе с вами
          </p>
        </div>
      ) : (
        <div className="grid gap-1.5">
          <LinkRow link={`${window.location.origin}/w/${view.code}`} />
          <p className={note}>Гость откроет ссылку без регистрации.</p>
        </div>
      )}

      {guests.length > 0 && (
        <div className="grid gap-1.5">
          <span className={note}>
            Гости · {online} из {MAX_GUESTS_ONLINE}
          </span>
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
                  spinning={spinning}
                  onRight={(kind, gamepad, mkControl) => {
                    setPressed(mine(kind));
                    share.setGuest(guest.id, gamepad, mkControl);
                  }}
                  onKick={() => {
                    setPressed(null);
                    share.kick(guest.id);
                  }}
                />
              );
            })}
          </ul>
        </div>
      )}

      {mkHolder !== undefined && (
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 text-xs">
            Клавиатура и мышь у гостя {mkHolder.name}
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

      {view.code !== null && (
        <Button
          variant="ghost"
          size="sm"
          className="justify-self-start text-muted-foreground"
          onClick={share.revoke}
        >
          Отозвать ссылку
        </Button>
      )}
    </div>
  );
}
