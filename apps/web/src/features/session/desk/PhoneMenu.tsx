// Меню на горизонтальном телефоне: почти всё видно без прокрутки, игра остаётся слева.
import type { StreamSettings } from "@cg/rpc";
import { Gamepad2, X } from "lucide-react";
import { type RefObject, useEffect, useRef } from "react";
import type { ScreenGamepadController } from "@/features/gamepad";
import { GuestStrip, type ShareController } from "@/features/share";
import { cn } from "@/shared/lib/utils";
import { type PlayedClock, PlayedTime } from "../PlayedTime";
import type { QualityLimits } from "../QualityControls";
import type { WindowsController } from "../useSessionWindows";
import { WindowsPanel } from "../WindowsPanel";
import { Cover, type DeskGame, deskButton, EndButton } from "./parts";
import { SettingsTiles } from "./SettingsTiles";

const noop = () => {};

export function PhoneMenu({
  game,
  gameName,
  played,
  settings,
  onChange,
  limits,
  share,
  windows,
  gamepad,
  rootRef,
  escapeCloses,
  onClose,
  onEditGamepad,
  onEndGame,
}: {
  game: DeskGame;
  gameName: string;
  played: PlayedClock;
  settings: StreamSettings;
  onChange: (patch: Partial<StreamSettings>) => void;
  limits: QualityLimits;
  share?: ShareController | undefined;
  windows?: WindowsController | undefined;
  gamepad?: ScreenGamepadController | undefined;
  rootRef: RefObject<HTMLElement | null>;
  /** В полном экране Esc — клавиша игры. */
  escapeCloses: boolean;
  onClose: () => void;
  onEditGamepad: () => void;
  onEndGame: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus({ preventScroll: true }), []);
  const pad = gamepad?.available === true ? gamepad : undefined;

  return (
    <>
      {/* `click`, а не `pointerdown`: слой исчез бы под пальцем, и касание досталось бы игре. */}
      <div
        aria-hidden
        data-testid="phone-menu-outside"
        className="absolute inset-0 z-30"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-label="Меню игры"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !escapeCloses) return;
          // Окно прав гостя Radix закрывает сам.
          if (!event.defaultPrevented) onClose();
        }}
        className="absolute inset-y-0 right-0 z-40 flex w-[min(352px,60vw)] flex-col gap-2 bg-[#0f1218] py-2.5 pr-[calc(env(safe-area-inset-right)+14px)] pl-3.5 text-brand-text animate-in slide-in-from-right-8 fade-in-0 duration-200 motion-reduce:animate-none"
      >
        <div className="flex items-center gap-2.5">
          <Cover appId={game.appId} className="h-12 w-8 rounded-md" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold">{gameName}</p>
            <PlayedTime
              played={played}
              className="block text-[22px] leading-tight font-semibold tracking-tight"
            />
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Закрыть меню"
            onClick={onClose}
            className={cn(deskButton, "size-10 shrink-0 bg-white/7")}
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col justify-between gap-2 overflow-y-auto">
          {/* Фокус игре вернёт закрытие меню: уйди он раньше, меню закрылось бы само. */}
          <GuestStrip
            compact
            owner={game.owner}
            share={share}
            container={rootRef.current}
            onDone={noop}
          />
          {windows !== undefined && (
            <div className="text-[13px]">
              <WindowsPanel
                windows={windows}
                listClassName="max-h-[84px] grid-cols-2 gap-1.5"
                itemClassName="h-9 rounded-lg bg-white/5 px-2.5"
              />
            </div>
          )}
          <SettingsTiles
            look="landscape"
            settings={settings}
            onChange={onChange}
            limits={limits}
            gamepad={pad}
          />
        </div>
        <div className="flex shrink-0 gap-1.5">
          {pad !== undefined && (
            <button
              type="button"
              onClick={onEditGamepad}
              className={cn(
                deskButton,
                "h-10 flex-[1.35] bg-white/7 text-[13px] whitespace-nowrap",
              )}
            >
              <Gamepad2 aria-hidden className="size-4" />
              Настроить кнопки
            </button>
          )}
          <EndButton onClick={onEndGame} className="h-10 flex-1 text-[13px]" />
        </div>
      </div>
    </>
  );
}
