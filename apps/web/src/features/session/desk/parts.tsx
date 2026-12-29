// Общее у панелей вокруг игры: на компьютере, под игрой на телефоне и в меню телефона.
import { LogOut, Settings2 } from "lucide-react";
import {
  type MouseEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { StripOwner } from "@/features/share";
import { coverUrls } from "@/shared/lib/gameHero";
import { useFirstImage } from "@/shared/lib/useFirstImage";
import { cn } from "@/shared/lib/utils";
import { onFrameDocument } from "../frameDocument";
import { focusStream } from "../fullscreen";

/** Список окон виден всю игру, а каждый запрос — процесс в контейнере: спрашиваем реже, чем меню. */
export const WINDOWS_REFRESH_MS = 10_000;

/** Что за игра и кто играет. */
export type DeskGame = {
  readonly appId: number;
  readonly owner: StripOwner;
  /** Сколько секунд сегодня играли в эту игру до этой сессии. */
  readonly earlierTodaySeconds: number;
};

export function Cover({
  appId,
  className,
}: {
  appId: number;
  className: string;
}) {
  const { src, onError } = useFirstImage(coverUrls(appId));
  if (src === undefined) return null;
  return (
    <img
      src={src}
      alt=""
      onError={onError}
      className={cn("shrink-0 object-cover", className)}
    />
  );
}

/**
 * Клик по панели возвращает фокус игре, иначе клавиши остались бы на кнопке; `data-keep-focus` —
 * там, где фокус нужен самой панели.
 */
export function useRefocus(frameRef: RefObject<HTMLIFrameElement | null>) {
  const refocus = () => focusStream(frameRef.current);
  // `detail` — 0 у нажатия с клавиатуры: тому, кто ходит по панели клавишами, фокус оставляем.
  const onPanelClick = (event: MouseEvent) => {
    if (event.detail === 0) return;
    if ((event.target as Element).closest("[data-keep-focus]") !== null) return;
    refocus();
  };
  return { refocus, onPanelClick };
}

/** Плитки настроек: открыты, пока не нажали кнопку ещё раз или саму игру. */
export function useSettingsPanel(
  frameRef: RefObject<HTMLIFrameElement | null>,
) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = frameRef.current;
    if (!open || frame === null) return;
    // На низком экране плитки оказываются под прокруткой.
    ref.current?.scrollIntoView?.({ block: "nearest" });
    const close = () => setOpen(false);
    return onFrameDocument(frame, (doc) => {
      // Не `mousedown`: касания Selkies отменяет, и до мыши они не доходят.
      doc.addEventListener("pointerdown", close, true);
      return () => doc.removeEventListener("pointerdown", close, true);
    });
  }, [open, frameRef]);
  return { open, toggle: () => setOpen((now) => !now), ref };
}

export const deskButton =
  "flex cursor-pointer items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-colors";

export function SettingsButton({
  open,
  onClick,
  className,
}: {
  open: boolean;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls="desk-settings"
      onClick={onClick}
      className={cn(
        deskButton,
        open
          ? "bg-brand-cyan/15 text-brand-cyan"
          : "bg-white/7 hover:bg-white/12",
        className,
      )}
    >
      <Settings2 aria-hidden className="size-[17px]" />
      Настройки
    </button>
  );
}

export function EndButton({
  onClick,
  className,
}: {
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      data-keep-focus
      onClick={onClick}
      className={cn(
        deskButton,
        "bg-white/7 hover:bg-destructive/60 hover:text-white active:bg-destructive/60",
        className,
      )}
    >
      <LogOut aria-hidden className="size-[17px]" />
      Закончить
    </button>
  );
}
