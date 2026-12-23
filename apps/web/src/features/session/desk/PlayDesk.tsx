// Панели вокруг игры, когда она не на весь экран. Саму игру двигает `useStreamPreview`, размеры —
// `.play-desk` в styles.css. Клик мышью по панели возвращает фокус игре, иначе клавиши остались бы
// на кнопке; `data-keep-focus` — там, где фокус нужен самой панели.
import type { StreamSettings } from "@cg/rpc";
import { LogOut, Maximize, Settings2 } from "lucide-react";
import {
  type MouseEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ScreenGamepadController } from "@/features/gamepad";
import {
  GuestStrip,
  type ShareController,
  type StripOwner,
} from "@/features/share";
import { formatMinutes } from "@/shared/lib/formatTime";
import { coverUrl } from "@/shared/lib/gameHero";
import type { LagCause } from "@/shared/lib/lag";
import { cn } from "@/shared/lib/utils";
import { onFrameDocument } from "../frameDocument";
import { focusStream } from "../fullscreen";
import { type PlayedClock, PlayedTime } from "../PlayedTime";
import type { QualityLimits } from "../QualityControls";
import type { SelkiesBridge } from "../selkiesBridge";
import type { WindowsController } from "../useSessionWindows";
import { WindowsPanel } from "../WindowsPanel";
import { DeskStats } from "./DeskStats";
import { SettingsTiles } from "./SettingsTiles";

/** Список окон виден всю игру, а каждый запрос — процесс в контейнере: спрашиваем реже, чем меню. */
const WINDOWS_REFRESH_MS = 10_000;

/** То, что панелям нужно сверх обычного экрана игры. */
export type DeskView = {
  readonly appId: number;
  readonly owner: StripOwner;
  /** Сколько секунд сегодня играли в эту игру до этой сессии. */
  readonly earlierTodaySeconds: number;
  readonly bridge: SelkiesBridge;
  readonly frameGeneration: number;
  readonly causes: ReadonlyArray<LagCause> | null;
  /** Мышь захвачена игрой. */
  readonly captured: boolean;
};

const deskButton =
  "flex h-[42px] cursor-pointer items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-colors";

function Cover({ appId }: { appId: number }) {
  const src = coverUrl(appId);
  const [failed, setFailed] = useState<string | null>(null);
  if (src === null || failed === src) return null;
  return (
    <img
      src={src}
      alt=""
      onError={() => setFailed(src)}
      className="h-[120px] w-20 shrink-0 rounded-lg object-cover"
    />
  );
}

export function PlayDesk({
  desk,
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
  desk: DeskView;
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
  onEndGame: () => void;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const tilesRef = useRef<HTMLDivElement>(null);
  const { captured } = desk;

  useEffect(() => {
    const frame = frameRef.current;
    if (!settingsOpen || frame === null) return;
    // На низком экране плитки оказываются под прокруткой.
    tilesRef.current?.scrollIntoView?.({ block: "nearest" });
    const close = () => setSettingsOpen(false);
    return onFrameDocument(frame, (doc) => {
      doc.addEventListener("mousedown", close, true);
      return () => doc.removeEventListener("mousedown", close, true);
    });
  }, [settingsOpen, frameRef]);

  const refocus = () => focusStream(frameRef.current);
  // `detail` — 0 у нажатия с клавиатуры: тому, кто ходит по панели клавишами, фокус оставляем.
  const onPanelClick = (event: MouseEvent) => {
    if (event.detail === 0) return;
    if ((event.target as Element).closest("[data-keep-focus]") !== null) return;
    refocus();
  };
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
          {settingsOpen && (
            <div
              ref={tilesRef}
              id="desk-settings"
              className="mt-auto pt-4 animate-in fade-in-0 slide-in-from-bottom-2 duration-200 motion-reduce:animate-none"
            >
              <SettingsTiles
                settings={settings}
                onChange={onChange}
                limits={limits}
                gamepad={gamepad?.available === true ? gamepad : undefined}
              />
            </div>
          )}
        </div>
        <div className="grid shrink-0 grid-cols-2 gap-2">
          <button
            type="button"
            aria-expanded={settingsOpen}
            aria-controls="desk-settings"
            onClick={() => setSettingsOpen((open) => !open)}
            className={cn(
              deskButton,
              settingsOpen
                ? "bg-brand-cyan/15 text-brand-cyan"
                : "bg-white/7 hover:bg-white/12",
            )}
          >
            <Settings2 aria-hidden className="size-[17px]" />
            Настройки
          </button>
          <button
            type="button"
            data-keep-focus
            onClick={onEndGame}
            className={cn(
              deskButton,
              "bg-white/7 hover:bg-destructive/60 hover:text-white",
            )}
          >
            <LogOut aria-hidden className="size-[17px]" />
            Закончить
          </button>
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
          <Cover appId={desk.appId} />
          <div className="min-w-0">
            <p className="truncate text-[19px] font-semibold" title={gameName}>
              {gameName}
            </p>
            <PlayedTime
              played={played}
              className="mt-0.5 block text-[34px] leading-tight font-semibold tracking-tight"
            />
            {desk.earlierTodaySeconds > 0 && (
              <p className="mt-1 text-[13px] text-brand-muted">
                сегодня{" "}
                {formatMinutes(
                  Math.floor((desk.earlierTodaySeconds + played.seconds) / 60),
                )}
              </p>
            )}
          </div>
        </div>
        <GuestStrip
          owner={desk.owner}
          share={share}
          container={rootRef.current}
          onDone={refocus}
        />
        <DeskStats
          bridge={desk.bridge}
          frameGeneration={desk.frameGeneration}
          causes={desk.causes}
        />
      </footer>
    </>
  );
}
