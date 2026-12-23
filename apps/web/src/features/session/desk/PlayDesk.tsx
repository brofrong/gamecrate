// Панели вокруг игры, когда она не на весь экран. Саму игру двигает `useStreamPreview`, размеры —
// `.play-desk` в styles.css.
import type { StreamSettings } from "@cg/rpc";
import { Maximize } from "lucide-react";
import type { RefObject } from "react";
import type { ScreenGamepadController } from "@/features/gamepad";
import { GuestStrip, type ShareController } from "@/features/share";
import { formatMinutes } from "@/shared/lib/formatTime";
import type { LagCause } from "@/shared/lib/lag";
import { cn } from "@/shared/lib/utils";
import { type PlayedClock, PlayedTime } from "../PlayedTime";
import type { QualityLimits } from "../QualityControls";
import type { SelkiesBridge } from "../selkiesBridge";
import type { WindowsController } from "../useSessionWindows";
import { WindowsPanel } from "../WindowsPanel";
import { DeskStats } from "./DeskStats";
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

/** Числа внизу и захват мыши — только у панелей на компьютере. */
export type DeskStream = {
  readonly bridge: SelkiesBridge;
  readonly frameGeneration: number;
  readonly causes: ReadonlyArray<LagCause> | null;
  /** Мышь захвачена игрой. */
  readonly captured: boolean;
};

export function PlayDesk({
  game,
  stream,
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
  onTutorial,
  onEndGame,
}: {
  game: DeskGame;
  stream: DeskStream;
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
  onFullscreen: () => void;
  onTutorial: (() => void) | undefined;
  onEndGame: () => void;
}) {
  const { captured } = stream;
  const settingsPanel = useSettingsPanel(frameRef);
  const { refocus, onPanelClick } = useRefocus(frameRef);
  const panel = cn(
    "absolute transition-opacity duration-200 motion-reduce:transition-none",
    captured && "opacity-45",
  );

  return (
    <>
      <aside
        aria-label="Управление игрой"
        onClick={onPanelClick}
        className={cn(
          panel,
          "top-(--desk-y) left-(--desk-x) flex h-(--game-h) w-(--side-w) flex-col px-5",
        )}
      >
        <button
          type="button"
          onClick={onFullscreen}
          className="stage-gradient flex h-[50px] shrink-0 cursor-pointer items-center justify-center gap-2.5 rounded-xl text-[15px] font-semibold text-white transition-[filter] hover:brightness-115"
        >
          <Maximize aria-hidden className="size-[19px]" />
          На весь экран
        </button>
        <div className="-mx-2.5 mt-5 mb-2.5 flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5">
          {windows !== undefined && (
            <section aria-labelledby="desk-windows">
              <h2 id="desk-windows" className="mb-2 text-sm font-semibold">
                Окна
              </h2>
              <div className="-mx-2 text-sm">
                <WindowsPanel
                  windows={windows}
                  refreshMs={WINDOWS_REFRESH_MS}
                  paused={captured}
                  listClassName="max-h-none"
                />
              </div>
            </section>
          )}
          {settingsPanel.open && (
            <div
              ref={settingsPanel.ref}
              id="desk-settings"
              className="mt-auto pt-4 animate-in fade-in-0 slide-in-from-bottom-2 duration-200 motion-reduce:animate-none"
            >
              <SettingsTiles
                settings={settings}
                onChange={onChange}
                limits={limits}
                gamepad={gamepad?.available === true ? gamepad : undefined}
                onTutorial={onTutorial}
              />
            </div>
          )}
        </div>
        <div className="grid shrink-0 grid-cols-2 gap-2">
          <SettingsButton
            open={settingsPanel.open}
            onClick={settingsPanel.toggle}
            className="h-[42px]"
          />
          <EndButton onClick={onEndGame} className="h-[42px]" />
        </div>
      </aside>

      <footer
        aria-label="Сейчас в игре"
        onClick={onPanelClick}
        className={cn(
          panel,
          "top-[calc(var(--desk-y)+var(--game-h)+12px)] left-(--desk-x) flex h-(--foot-h) w-[calc(var(--side-w)+var(--game-w))] items-center",
        )}
      >
        <div className="flex w-(--side-w) shrink-0 items-center gap-4 px-5">
          <Cover appId={game.appId} className="h-[120px] w-20 rounded-lg" />
          <div className="min-w-0">
            <p className="truncate text-[19px] font-semibold" title={gameName}>
              {gameName}
            </p>
            <PlayedTime
              played={played}
              className="mt-0.5 block text-[34px] leading-tight font-semibold tracking-tight"
            />
            {game.earlierTodaySeconds > 0 && (
              <p className="mt-1 text-[13px] text-brand-muted">
                сегодня{" "}
                {formatMinutes(
                  Math.floor((game.earlierTodaySeconds + played.seconds) / 60),
                )}
              </p>
            )}
          </div>
        </div>
        <GuestStrip
          owner={game.owner}
          share={share}
          container={rootRef.current}
          onDone={refocus}
        />
        <DeskStats
          bridge={stream.bridge}
          frameGeneration={stream.frameGeneration}
          causes={stream.causes}
        />
      </footer>
    </>
  );
}
