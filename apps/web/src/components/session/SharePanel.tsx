// Раздел «Поделиться» в меню сессии (спека «Ссылка на сессию» §7): кнопка «Скопировать
// ссылку» `/w/<код>` (сам адрес не показываем) с подсказкой, гости с правами (👁 только
// смотреть / 🎮 геймпад с номером места / ⌨️ клавиатура — может быть у нескольких гостей
// сразу / 🖱 мышь — только у одного, подразумевает клавиатуру), ✕ — выгнать, «Вернуть себе»
// (забирает только мышь). Пока агент не применил правку (`pending`), на только что нажатой
// иконке — маленький спиннер. Данные и действия — `ShareController` (`useShare`), сам раздел
// в RPC не ходит.
import {
  MAX_GUESTS_ONLINE,
  type ShareGuestRow,
  type ShareOwnerView,
} from "@cg/rpc";
import {
  Check,
  Eye,
  Gamepad2,
  Keyboard,
  Link2,
  LoaderCircle,
  Mouse,
  X,
} from "lucide-react";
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
  keyboardShare,
  spinning,
  onRight,
  onKick,
}: {
  guest: ShareGuestRow;
  /** Все места на геймпаде заняты другими. */
  padsFull: boolean;
  keyboardShare: ShareOwnerView["keyboardShare"];
  /** Спиннер на иконке: `"watch"`/`"gamepad"`/`"keyboard"`/`"mouse"` или `null`. */
  spinning: string | null;
  onRight: (
    kind: string,
    gamepad: boolean,
    keyboard: boolean,
    mouse: boolean,
  ) => void;
  onKick: () => void;
}) {
  const gamepad = guest.slot !== null;
  const watching = !gamepad && !guest.keyboard && !guest.mouse;
  const padLocked = !gamepad && padsFull;
  // Мышь всегда даёт клавиатуру (решение оркестратора) — на старом сервере только так и
  // выдаётся клавиатура, поэтому кнопка мыши там подписана явно.
  const mouseLabel =
    keyboardShare === "old_server" ? "Клавиатура и мышь" : "Мышь";
  const kbDisabled = keyboardShare !== "ok" || guest.mouse;
  const kbTitle =
    keyboardShare === "old_server"
      ? unavailableText.old_server
      : guest.mouse && keyboardShare === "ok"
        ? "С мышью клавиатура включена всегда"
        : undefined;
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
          if (!watching) onRight("watch", false, false, false);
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
        onClick={() =>
          onRight("gamepad", !gamepad, guest.keyboard, guest.mouse)
        }
      >
        <Gamepad2 />
        {guest.slot !== null && <span>{guest.slot}</span>}
      </RightButton>
      <RightButton
        label="Клавиатура"
        pressed={guest.keyboard || guest.mouse}
        disabled={kbDisabled}
        {...(kbTitle !== undefined ? { title: kbTitle } : {})}
        spinning={spinning === "keyboard"}
        onClick={() =>
          onRight("keyboard", gamepad, !guest.keyboard, guest.mouse)
        }
      >
        <Keyboard />
      </RightButton>
      <RightButton
        label={mouseLabel}
        pressed={guest.mouse}
        spinning={spinning === "mouse"}
        onClick={() => onRight("mouse", gamepad, guest.keyboard, !guest.mouse)}
      >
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

/** Адрес гостевой страницы для кода ссылки. */
const linkOf = (code: string) => `${window.location.origin}/w/${code}`;

/** Создание ссылки не удалось — тост уже показал `create`, поле с адресом не нужно. */
class CreateFailed extends Error {}

/**
 * Единственная кнопка ссылки: адрес на экране не показываем, только копируем. Ссылки ещё
 * нет — первый клик заводит её (`create`) и кладёт в буфер в том же жесте: обещание адреса
 * уходит в `ClipboardItem`, иначе Safari отказал бы в записи после ответа сервера. Получилось —
 * галочка с анимацией и «Скопировано»; буфер отказал или его нет — адрес в поле, выделен.
 */
function CopyLinkButton({
  code,
  create,
}: {
  code: string | null;
  create: ShareController["create"];
}) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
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

  /** Записать адрес в буфер; `code === null` — сначала завести ссылку. */
  const write = async () => {
    // Нет `navigator.clipboard` (страница не по HTTPS) — TypeError, как и отказ.
    if (code !== null) return navigator.clipboard.writeText(linkOf(code));
    const link = create().then((created) => {
      if (created === null) throw new CreateFailed();
      return linkOf(created);
    });
    if (typeof ClipboardItem !== "undefined") {
      try {
        const blob = link.then(
          (text) => new Blob([text], { type: "text/plain" }),
        );
        return await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": blob }),
        ]);
      } catch (error) {
        if (error instanceof CreateFailed) throw error;
        // Браузер без обещаний в `ClipboardItem` — пробуем обычной записью ниже.
      }
    }
    return navigator.clipboard.writeText(await link);
  };

  const copy = async () => {
    setBusy(true);
    try {
      await write();
      setCopied(true);
    } catch (error) {
      if (!(error instanceof CreateFailed)) setManual((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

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
