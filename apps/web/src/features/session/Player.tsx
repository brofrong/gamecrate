// Экран загрузки лежит поверх уже загружаемого, но скрытого стрима.
import {
  defaultStreamSettings,
  type SessionState,
  type SessionView,
  type StreamSettings,
} from "@cg/rpc";
import { type RefObject, useEffect, useRef, useState } from "react";
import { ScreenGamepad, useScreenGamepad } from "@/features/gamepad";
import {
  canFullscreen,
  enterFullscreen,
  focusStream,
  focusStreamOnClick,
  useIsFullscreen,
} from "@/features/session/fullscreen";
import {
  createSelkiesBridge,
  type SelkiesBridge,
} from "@/features/session/selkiesBridge";
import {
  type ReportStream,
  useStreamHealth,
} from "@/features/session/useStreamHealth";
import { useStreamStats } from "@/features/session/useStreamStats";
import type { StreamSettingsControl } from "@/features/session/useStreamSettings";
import { revealDue, showsLoading } from "@/features/session/loadingSteps";
import { usePointerCaptured } from "@/features/session/usePointerCaptured";
import { useStreamPreview } from "@/features/session/streamPreview";
import { streamFrameSrc } from "@/features/session/streamSrc";
import { cn } from "@/shared/lib/utils";
import { IdlePrompt } from "./IdlePrompt";
import { LoadingScreen } from "./LoadingScreen";
import { afterBreak, SessionControls } from "./SessionControls";
import { InputTakenBar } from "./InputTakenBar";
import { LimitWarning } from "./LimitWarning";
import { CapturedHint } from "./desk/CapturedHint";
import { useDeskMode } from "./desk/useDesk";
import { noQualityLimits, type QualityLimits } from "./QualityControls";
import { StatsOverlay } from "./StatsOverlay";
import type { ShareController, StripOwner } from "@/features/share";
import type { WindowsController } from "./useSessionWindows";
import { SessionStatus } from "./SessionStatus";
import { SteamQrLogin, type SteamQrLoginComponent } from "@/features/account";

const streamStates: ReadonlySet<SessionState> = new Set([
  "starting",
  "playing",
  "idle_warning",
  "disconnected",
]);

/** В этих состояниях часы в меню тикают между обновлениями с сервера. */
const clockStates: ReadonlySet<SessionState> = new Set([
  "playing",
  "idle_warning",
]);

export const showsStream = (view: SessionView) =>
  view.streamReady && streamStates.has(view.state);

const LOADING_TICK_MS = 1_000;

function useLoadingTick(active: boolean) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => tick((n) => n + 1), LOADING_TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
}

/** Когда (`Date.now()`) клиент увидел текущее значение `key`. */
function useChangedAt(key: string): number {
  const since = useRef({ key, at: Date.now() });
  if (since.current.key !== key) since.current = { key, at: Date.now() };
  return since.current.at;
}

function useMsSince(key: string): number {
  return Date.now() - useChangedAt(key);
}

/**
 * Часы браузера с поправкой на `serverNow`: таймеры загрузки не врут из-за расхождения часов и
 * не обнуляются при перезагрузке страницы.
 */
function useServerNow(view: SessionView): number {
  const serverNow = view.timing?.serverNow ?? null;
  const receivedAt = useChangedAt(`${view.id}/${serverNow}`);
  return serverNow === null
    ? Date.now()
    : Date.now() + (Date.parse(serverNow) - receivedAt);
}

/** Через сколько перезагрузить iframe, если прокси ответил 5xx (Selkies ещё не поднялся). */
const STREAM_RETRY_MS = 3_000;

/** Iframe того же origin; `undefined` — статус неизвестен. */
const frameStatus = (frame: HTMLIFrameElement): number | undefined => {
  try {
    const [entry] =
      frame.contentWindow?.performance.getEntriesByType("navigation") ?? [];
    const status = (entry as { responseStatus?: number } | undefined)
      ?.responseStatus;
    return typeof status === "number" && status > 0 ? status : undefined;
  } catch {
    return undefined;
  }
};

/** Общий для владельца (`Player`) и гостя (`/w/$code`); повтор после 5xx не теряет токен и якорь. */
export function StreamFrame({
  sessionId,
  token,
  viewer,
  slot = null,
  hidden,
  onLoad,
  ref,
}: {
  sessionId: string;
  /** Токен Selkies (`SessionView.streamToken` у владельца) или `null` — сессия без защиты. */
  token: string | null;
  viewer: boolean;
  /**
   * Место геймпада гостя (2–4): `#player<slot>` вместо `#shared`. Смена якоря документ не
   * перезагружает — страница гостя перемонтирует iframe (`key`).
   */
  slot?: number | null;
  /** Под экраном загрузки: без фокуса и ввода — Tab не уводит клавиши в скрытый стол. */
  hidden: boolean;
  onLoad: (frame: HTMLIFrameElement) => void;
  ref: RefObject<HTMLIFrameElement | null>;
}) {
  const src = streamFrameSrc(sessionId, token, viewer, slot);
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Повтор идёт через about:blank: его загрузка служебная — после неё ставим `src` заново. */
  const blanked = useRef(false);
  useEffect(() => () => clearTimeout(retry.current), []);

  // Без этого в Zen (Firefox) игра остаётся без клавиатуры: мышь работает, клавиши — нет.
  useEffect(() => {
    const frame = ref.current;
    if (frame === null || hidden) return;
    focusStream(frame);
    return focusStreamOnClick(frame);
  }, [ref, hidden]);

  return (
    <iframe
      ref={ref}
      title="Игра"
      src={src}
      allow="autoplay; fullscreen; gamepad; clipboard-read; clipboard-write"
      inert={hidden}
      aria-hidden={hidden || undefined}
      className="absolute inset-0 size-full border-0"
      onLoad={(event) => {
        const frame = event.currentTarget;
        if (blanked.current) {
          blanked.current = false;
          frame.src = src;
          return;
        }
        onLoad(frame);
        const status = frameStatus(frame);
        if (status !== undefined && status >= 500) {
          clearTimeout(retry.current);
          // На странице ошибки прокси Selkies адрес не трогал: reload сохраняет `?token=` и якорь.
          // Окно недоступно — тот же адрес через about:blank: совпавший адрес с якорем — лишь
          // переход по якорю, документ не перезагружается.
          retry.current = setTimeout(() => {
            try {
              frame.contentWindow?.location.reload();
            } catch {
              blanked.current = true;
              frame.src = "about:blank";
            }
          }, STREAM_RETRY_MS);
        }
      }}
    />
  );
}

/** Для тестов и превью, где маршрут не подал свои: без сохранения. */
const defaultStreamSettingsControl: StreamSettingsControl = {
  settings: defaultStreamSettings,
  loaded: false,
  update: () => {},
};

/** `frameGeneration` растёт с каждым `load`: новый документ стрима — новые глобалы Selkies. */
function useSelkiesBridge(
  bridge: SelkiesBridge,
  settings: StreamSettings,
  onFrameLoad: ((frame: HTMLIFrameElement) => void) | undefined,
) {
  const [frameGeneration, setFrameGeneration] = useState(0);

  const prevSettings = useRef(settings);
  useEffect(() => {
    const prev = prevSettings.current;
    prevSettings.current = settings;
    if (prev !== settings) bridge.update(prev, settings);
  }, [bridge, settings]);

  useEffect(() => () => bridge.detach(), [bridge]);

  const onLoad = (frame: HTMLIFrameElement) => {
    bridge.attach(frame);
    setFrameGeneration((n) => n + 1);
    onFrameLoad?.(frame);
  };

  return { frameGeneration, onLoad };
}

/** Профиль ещё не пришёл. */
const unknownOwner: StripOwner = { name: "Ты", email: null, image: null };

export function Player({
  view,
  onExit,
  onHere,
  onLibrary,
  onFrameLoad,
  onPlayAgain,
  QrLogin = SteamQrLogin,
  streamSettings = defaultStreamSettingsControl,
  bridge: bridgeProp,
  qualityLimits = noQualityLimits,
  higherTariffExists = false,
  share,
  windows,
  reportStream,
  toast,
  onTutorialDone,
  owner = unknownOwner,
  earlierTodaySeconds = 0,
}: {
  view: SessionView;
  /** И «Отменить» на экране загрузки. */
  onExit: () => void;
  onHere: () => void;
  onLibrary: () => void;
  onFrameLoad?: (frame: HTMLIFrameElement) => void;
  /** Установщик не дождался входа в Steam: «Готово» на экране QR запускает игру заново. */
  onPlayAgain: () => void;
  QrLogin?: SteamQrLoginComponent;
  streamSettings?: StreamSettingsControl;
  bridge?: SelkiesBridge;
  /**
   * Режет битрейт, отправляемый в Selkies, и запирает разрешения выше потолка. План не
   * загрузился — `noQualityLimits` (как у тарифа по умолчанию «Базовый»).
   */
  qualityLimits?: QualityLimits;
  /** Есть открытый тариф выше — подсказка на экране загрузки. */
  higherTariffExists?: boolean;
  /** Раздел меню и плашка «Вернуть себе»; нет — без них. */
  share?: ShareController;
  /** Раздел меню «Окна»; нет — без него. */
  windows?: WindowsController;
  /** Отправка замеров стрима; нет — причина лага считается только по данным браузера. */
  reportStream?: ReportStream;
  /** Плашка поверх игры, пока идёт стрим. */
  toast?: React.ReactNode;
  /** Обучение или обход меню пройдены до последнего шага. */
  onTutorialDone?: () => void;
  /** Аватар на нижней панели. */
  owner?: StripOwner;
  /** Сколько секунд сегодня играли в эту игру до этой сессии. */
  earlierTodaySeconds?: number;
}) {
  const { settings } = streamSettings;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const capMbpsRef = useRef(qualityLimits.maxBitrateMbps);
  capMbpsRef.current = qualityLimits.maxBitrateMbps;
  const [ownBridge] = useState(() =>
    createSelkiesBridge(
      () => settingsRef.current,
      () => capMbpsRef.current,
    ),
  );
  const bridge = bridgeProp ?? ownBridge;
  const { frameGeneration, onLoad } = useSelkiesBridge(
    bridge,
    settings,
    onFrameLoad,
  );
  const rootRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const previewRef = useRef<HTMLButtonElement>(null);
  const gameRef = useRef<HTMLDivElement>(null);
  const fullscreen = useIsFullscreen();
  const deskMode = useDeskMode();
  useStreamPreview(
    rootRef,
    frameRef,
    previewRef,
    gameRef,
    deskMode === "phone" ? 0 : 14,
  );

  // «Показать экран» — до конца сессии. Хранится id: «Играть снова» уводит на новую сессию в том же `Player`.
  const [revealedId, setRevealedId] = useState<string | null>(null);
  const stream = showsStream(view);
  // Открыть можно только готовую трансляцию — без неё снова экран загрузки.
  const loading = showsLoading(view, revealedId === view.id && stream);
  useLoadingTick(loading);
  // Полоске, пока у этапа нет серверной отметки.
  const msInStage = useMsSince(
    `${view.id}/${view.state}/${view.stage}/${view.installStage}`,
  );
  const nowServerMs = useServerNow(view);
  // Раз предложенная, кнопка остаётся до конца загрузки — даже если новый этап ещё в норме.
  const offeredId = useRef<string | null>(null);
  if (stream && loading && revealDue(view, nowServerMs)) {
    offeredId.current = view.id;
  }
  const offered = stream && offeredId.current === view.id;
  // Игровое время приходит с сервера раз в несколько секунд — меню досчитывает от момента прихода.
  const playedAt = useChangedAt(`${view.id}/${view.playedSeconds}`);
  // Статистика — только над показанным стримом: под экраном загрузки и без стрима сбор выключен.
  const debug = stream && !loading ? settings.debug : "off";
  const stats = useStreamStats(bridge, frameGeneration, debug);
  const causes = useStreamHealth(
    bridge,
    frameGeneration,
    stream && !loading,
    reportStream,
  );

  const gamepad = useScreenGamepad({
    gameKey: view.appId,
    enabled: stream && !loading,
  });
  const desk =
    stream && !loading && !fullscreen && !gamepad.visible && !gamepad.editing
      ? deskMode
      : null;
  const captured = usePointerCaptured(frameRef, stream);
  const onStreamLoad = (frame: HTMLIFrameElement) => {
    onLoad(frame);
    gamepad.attachFrame(frame);
  };
  const portraitFullscreen = () => {
    if (rootRef.current === null) return;
    enterFullscreen(rootRef.current, frameRef.current, {
      lockMouse: false,
    }).catch(() => {});
  };

  if (!stream && !loading) {
    return (
      <SessionStatus
        view={view}
        onLibrary={onLibrary}
        onPlayAgain={onPlayAgain}
        QrLogin={QrLogin}
      />
    );
  }

  // Порядок детей постоянный: iframe первым — React не пересоздаёт его при смене
  // состояния и при снятии экрана загрузки, и стрим не переподключается.
  return (
    <main
      ref={rootRef}
      className={cn(
        "fixed inset-0",
        desk === null ? "bg-black" : "bg-[#0f1218] text-brand-text",
        desk === "wide" && "play-desk",
      )}
    >
      {stream && (
        <StreamFrame
          ref={frameRef}
          sessionId={view.id}
          token={view.streamToken}
          viewer={false}
          hidden={loading}
          onLoad={onStreamLoad}
        />
      )}
      {loading && (
        <LoadingScreen
          view={view}
          msInStage={msInStage}
          nowServerMs={nowServerMs}
          onCancel={onExit}
          onReveal={offered ? () => setRevealedId(view.id) : undefined}
          previewRef={previewRef}
          higherTariffExists={higherTariffExists}
        />
      )}
      {!loading &&
        view.state === "idle_warning" &&
        view.idleDeadline !== null && (
          <IdlePrompt deadline={view.idleDeadline} onHere={onHere} />
        )}
      {/* Внутри `<main>`: полный экран запрашивается на нём — снаружи плашку не видно. */}
      {!loading && view.limit !== null && <LimitWarning limit={view.limit} />}
      <ScreenGamepad
        gamepad={gamepad}
        frameRef={frameRef}
        panelsBelow={desk === "phone"}
        {...(canFullscreen() ? { onFullscreen: portraitFullscreen } : {})}
      />
      {/* Место игры у панелей и то, что лежит поверх неё; без панелей — весь экран. */}
      <div
        ref={desk === null ? undefined : gameRef}
        data-testid={desk === null ? undefined : "desk-game"}
        className={
          desk === null
            ? "contents"
            : cn(
                "pointer-events-none absolute",
                desk === "phone"
                  ? "inset-x-0 top-[env(safe-area-inset-top)] aspect-video"
                  : "top-(--desk-y) left-[calc(var(--desk-x)+var(--side-w))] h-(--game-h) w-(--game-w) rounded-[14px] ring-2 transition-shadow",
                desk === "wide" &&
                  (captured ? "ring-brand-cyan" : "ring-transparent"),
              )
        }
      >
        {/* «Коротко» на панелях есть и так. */}
        {!loading &&
          debug !== "off" &&
          !(desk === "wide" && debug === "short") && (
            <StatsOverlay
              mode={debug}
              snapshot={stats}
              causes={causes}
              wideControls={gamepad.available}
              corner={desk !== null}
            />
          )}
        {!loading && share !== undefined && (
          <InputTakenBar share={share} frameRef={frameRef} />
        )}
        {desk === "wide" && <CapturedHint captured={captured} />}
        {!loading && toast}
      </div>
      {!loading && (
        <SessionControls
          control={streamSettings}
          gameName={view.gameName}
          played={{
            seconds: view.playedSeconds,
            at: playedAt,
            running: clockStates.has(view.state),
          }}
          onExit={onExit}
          rootRef={rootRef}
          frameRef={frameRef}
          returning={afterBreak(view.previousPlayedAt, Date.now())}
          limits={qualityLimits}
          gamepad={gamepad}
          fullscreen={fullscreen}
          game={{ appId: view.appId, owner, earlierTodaySeconds }}
          desk={desk}
          stream={{ bridge, frameGeneration, causes, captured }}
          {...(onTutorialDone !== undefined ? { onTutorialDone } : {})}
          {...(share !== undefined ? { share } : {})}
          {...(windows !== undefined ? { windows } : {})}
        />
      )}
    </main>
  );
}
