// Вертикальный телефон: игра сверху во всю ширину, всё остальное — под ней. Играют горизонтально,
// с экранным геймпадом; здесь — пульт.
import type { StreamSettings } from "@cg/rpc";
import { Maximize } from "lucide-react";
import type { RefObject } from "react";
import type { ScreenGamepadController } from "@/features/gamepad";
import { GuestStrip, type ShareController } from "@/features/share";
import { formatMinutes } from "@/shared/lib/formatTime";
import { type PlayedClock, PlayedTime } from "../PlayedTime";
import type { QualityLimits } from "../QualityControls";
import type { WindowsController } from "../useSessionWindows";
import { WindowsPanel } from "../WindowsPanel";
import {
  Cover,
  type DeskGame,
  EndButton,
  SettingsButton,
  useRefocus,
  useSettingsPanel,
  WINDOWS_REFRESH_MS,
} from "./parts";
import { SettingsTiles } from "./SettingsTiles";

export function PhoneDesk({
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
  frameRef,
  onFullscreen,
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
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** Нет — браузер не разворачивает страницу (iPhone). */
  onFullscreen?: (() => void) | undefined;
  onEndGame: () => void;
}) {
  const settingsPanel = useSettingsPanel(frameRef);
  const { refocus, onPanelClick } = useRefocus(frameRef);

  return (
    <section
      aria-label="Управление игрой"
      onClick={onPanelClick}
      className="absolute inset-x-0 top-[calc(env(safe-area-inset-top)+56.25vw)] bottom-0 flex flex-col"
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-2">
          <div className="flex items-center gap-3">
            <Cover appId={game.appId} className="h-[84px] w-14 rounded-lg" />
            <div className="min-w-0">
              <p className="truncate text-base font-semibold">{gameName}</p>
              <PlayedTime
                played={played}
                className="block text-[32px] leading-tight font-semibold tracking-tight"
              />
              {game.earlierTodaySeconds > 0 && (
                <p className="text-[13px] text-brand-muted">
                  сегодня{" "}
                  {formatMinutes(
                    Math.floor(
                      (game.earlierTodaySeconds + played.seconds) / 60,
                    ),
                  )}
                </p>
              )}
            </div>
          </div>
          {onFullscreen !== undefined && (
            <button
              type="button"
              onClick={onFullscreen}
              className="stage-gradient mt-4 flex h-[52px] w-full cursor-pointer items-center justify-center gap-2.5 rounded-xl text-[15px] font-semibold text-white active:brightness-115"
            >
              <Maximize aria-hidden className="size-[19px]" />
              На весь экран
            </button>
          )}
          <p className="mt-2.5 text-center text-[13px] text-brand-muted">
            {gamepad?.on === true
              ? "Поверните телефон — появится геймпад"
              : "Поверните телефон — игра станет крупнее"}
          </p>
          <div className="mt-4">
            <GuestStrip
              compact
              owner={game.owner}
              share={share}
              container={rootRef.current}
              onDone={refocus}
            />
          </div>
          {windows !== undefined && (
            <section aria-labelledby="desk-windows" className="mt-4 text-sm">
              <h2 id="desk-windows" className="mb-2 font-semibold">
                Окна
              </h2>
              <WindowsPanel
                windows={windows}
                refreshMs={WINDOWS_REFRESH_MS}
                listClassName="max-h-none grid-cols-2 gap-2"
                itemClassName="h-11 rounded-xl bg-white/5 px-3"
              />
            </section>
          )}
        </div>
        {settingsPanel.open && (
          <div
            ref={settingsPanel.ref}
            id="desk-settings"
            className="absolute inset-x-0 bottom-0 max-h-full overflow-y-auto border-t border-white/10 bg-[#0f1218] px-4 pt-3.5 pb-1 animate-in fade-in-0 slide-in-from-bottom-4 duration-200 motion-reduce:animate-none"
          >
            <SettingsTiles
              look="portrait"
              settings={settings}
              onChange={onChange}
              limits={limits}
              gamepad={gamepad?.available === true ? gamepad : undefined}
            />
          </div>
        )}
      </div>
      <div className="grid shrink-0 grid-cols-2 gap-2 px-4 pt-2.5 pb-[calc(env(safe-area-inset-bottom)+14px)]">
        <SettingsButton
          open={settingsPanel.open}
          onClick={settingsPanel.toggle}
          className="h-12"
        />
        <EndButton onClick={onEndGame} className="h-12" />
      </div>
    </section>
  );
}
