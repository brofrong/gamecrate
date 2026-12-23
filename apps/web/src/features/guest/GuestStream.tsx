// Гость настройки стрима не шлёт — без `selkiesBridge`. Монтируется только после успешного входа,
// когда cookie `cg_guest` уже стоит: поток `share.watchGuest` идёт по своему сокету (`GuestApi`).
import {
  isTerminalSessionState,
  maxInputAgeMs,
  type SessionState,
  type ShareGuestView,
} from "@cg/rpc";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  Eye,
  Gamepad2,
  Keyboard,
  LoaderCircle,
  LogOut,
  Maximize,
  Minimize,
  Mouse,
  SlidersHorizontal,
} from "lucide-react";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBrand } from "@/brands";
import { FullscreenLoader } from "@/shared/ui/FullscreenLoader";
import {
  anyTouch,
  GamepadToggle,
  ScreenGamepad,
  useScreenGamepad,
} from "@/features/gamepad";
import {
  StreamFrame,
  canFullscreen,
  exitGameFullscreen,
  focusStream,
  lockLandscape,
  useIsFullscreen,
  type InputActivity,
  useInputActivity,
} from "@/features/session";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { resultErrorTag } from "@/shared/rpc";
import { guestHeartbeatAtom, guestWatchAtom } from "./GuestApi";

/** Период heartbeat гостя (онлайн — моложе 15 с). */
export const GUEST_HEARTBEAT_MS = 5_000;

/** Плашка гаснет без движения мыши; столько же держится сообщение о смене прав. */
export const GUEST_BAR_MS = 4_000;

const streamStates: ReadonlySet<SessionState> = new Set([
  "starting",
  "playing",
  "idle_warning",
  "disconnected",
]);

/** Владелец пропал или молчит: стрим идёт, но сессия может закончиться. */
const ownerAwayStates: ReadonlySet<SessionState> = new Set([
  "idle_warning",
  "disconnected",
]);

export function GuestNotice({
  text,
  spinner = false,
}: {
  text: string;
  spinner?: boolean;
}) {
  const brand = useBrand();
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
      {spinner && (
        <LoaderCircle
          aria-hidden
          className="size-6 animate-spin text-muted-foreground"
        />
      )}
      <p className="text-lg font-medium">{text}</p>
      <Link
        to="/"
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        {brand.title}
      </Link>
    </main>
  );
}

const STARTING = "Игра ещё запускается…";

/** `null` — стрим. */
const noticeFor = (view: ShareGuestView): string | null => {
  if (
    isTerminalSessionState(view.sessionState) ||
    view.sessionState === "stopping"
  )
    return "Сессия завершена";
  if (!view.linkActive) return "Ссылка больше не действует";
  if (view.kicked) return "Владелец отключил вас от сессии";
  if (
    !view.streamReady ||
    view.streamToken === null ||
    !streamStates.has(view.sessionState)
  )
    return STARTING;
  return null;
};

function useGuestHeartbeat(enabled: boolean, inputAgeMs: () => number) {
  const send = useAtomSet(guestHeartbeatAtom, { mode: "promiseExit" });
  const beat = useCallback(() => {
    const age = Math.min(inputAgeMs(), maxInputAgeMs);
    void send({ payload: { inputAgeMs: age } });
  }, [send, inputAgeMs]);

  useEffect(() => {
    if (!enabled) return;
    beat();
    const timer = setInterval(beat, GUEST_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [enabled, beat]);
}

/** С захваченной мышью `pointermove` идёт непрерывно — плашку он не показывает. */
const pointerLocked = (doc: Document) =>
  doc.pointerLockElement != null || document.pointerLockElement != null;

/**
 * Слушаем и документ iframe: движение мыши над игрой до страницы не доходит. С экранным
 * геймпадом (`touch`) движения не считаем: каждый стик держал бы плашку над игрой.
 */
function useBarVisible(touch: boolean) {
  const touchRef = useRef(touch);
  touchRef.current = touch;
  const [visible, setVisible] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const detachFrame = useRef<(() => void) | undefined>(undefined);

  const show = useCallback(() => {
    setVisible(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setVisible(false), GUEST_BAR_MS);
  }, []);

  useEffect(() => {
    show();
    const onMove = () => {
      if (!touchRef.current && !pointerLocked(document)) show();
    };
    document.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      document.removeEventListener("pointermove", onMove);
      clearTimeout(timer.current);
      detachFrame.current?.();
    };
  }, [show]);

  const attachFrame = useCallback(
    (frame: HTMLIFrameElement) => {
      detachFrame.current?.();
      detachFrame.current = undefined;
      try {
        const doc = frame.contentDocument;
        if (doc === null) return;
        const onMove = () => {
          if (!touchRef.current && !pointerLocked(doc)) show();
        };
        doc.addEventListener("pointermove", onMove, { passive: true });
        detachFrame.current = () =>
          doc.removeEventListener("pointermove", onMove);
      } catch {
        // Чужой origin (страница ошибки прокси) — только мышь над страницей.
      }
    },
    [show],
  );

  return { visible, show, attachFrame };
}

/**
 * Свою кнопку геймпада Selkies рисует гостю сам; с нашим геймпадом было бы два. Класс один и тот же
 * в Selkies 2.0 и 2.3.
 */
const hideSelkiesGamepadButton = (frame: HTMLIFrameElement) => {
  try {
    const doc = frame.contentDocument;
    if (doc?.head == null) return;
    const style = doc.createElement("style");
    style.textContent = ".player-gamepad-button{display:none!important}";
    doc.head.append(style);
  } catch {
    // Чужой origin (страница ошибки прокси) — кнопки там нет.
  }
};

function RightsLabel({
  view,
  grantedSlot,
  touch,
}: {
  view: ShareGuestView;
  grantedSlot: number | null;
  /** Экранный геймпад включён. */
  touch: boolean;
}) {
  const slot = grantedSlot ?? view.slot;
  if (slot !== null) {
    // Гостю показываем все его права, не только геймпад; `mouse` ⇒ `keyboard`.
    const extra = view.mouse
      ? " · у вас ещё клавиатура и мышь"
      : view.keyboard
        ? " · у вас ещё клавиатура"
        : "";
    const base =
      grantedSlot !== null
        ? `Вам дали геймпад: вы игрок ${slot}`
        : touch
          ? `Вы игрок ${slot} — играйте кнопками на экране`
          : `Вы игрок ${slot} — нажмите любую кнопку геймпада`;
    return (
      <>
        <Gamepad2 aria-hidden className="size-4 shrink-0" />
        {view.keyboard && <Keyboard aria-hidden className="size-4 shrink-0" />}
        {view.mouse && <Mouse aria-hidden className="-ml-1 size-4 shrink-0" />}
        <span className="min-w-0 truncate">{base + extra}</span>
      </>
    );
  }
  // В Selkies мышь всегда несёт клавиатуру — даже если `keyboard` в данных ложен.
  if (view.mouse)
    return (
      <>
        <Keyboard aria-hidden className="size-4 shrink-0" />
        <Mouse aria-hidden className="-ml-1 size-4 shrink-0" />
        <span className="min-w-0 truncate">
          У вас клавиатура и мышь — кликните по игре
        </span>
      </>
    );
  if (view.keyboard)
    return (
      <>
        <Keyboard aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 truncate">
          У вас клавиатура — кликните по игре
        </span>
      </>
    );
  return (
    <>
      <Eye aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{`Вы смотрите · ${view.name}`}</span>
    </>
  );
}

const iconClassName =
  "pointer-events-auto size-[34px] opacity-60 hover:opacity-100 focus-visible:opacity-100";

function GuestPlayer({
  view,
  token,
  input,
  onExit,
}: {
  view: ShareGuestView;
  /** `view.streamToken`, уже не `null`. */
  token: string;
  input: InputActivity;
  onExit: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const gamepad = useScreenGamepad({
    gameKey: "guest",
    enabled: view.slot !== null,
    mouseAllowed: view.mouse,
  });
  const touch = gamepad.available;
  const bar = useBarVisible(touch);
  const { show } = bar;
  const fullscreen = useIsFullscreen();

  // Три поля раздельно, не `keyboard || mouse`: забрали мышь, оставив клавиатуру, — тоже смена прав.
  const [grantedSlot, setGrantedSlot] = useState<number | null>(null);
  const prevRights = useRef({
    slot: view.slot,
    keyboard: view.keyboard,
    mouse: view.mouse,
  });
  useEffect(() => {
    const prev = prevRights.current;
    if (
      prev.slot === view.slot &&
      prev.keyboard === view.keyboard &&
      prev.mouse === view.mouse
    )
      return;
    prevRights.current = {
      slot: view.slot,
      keyboard: view.keyboard,
      mouse: view.mouse,
    };
    setGrantedSlot(
      view.slot !== null && view.slot !== prev.slot ? view.slot : null,
    );
    show();
    const timer = setTimeout(() => setGrantedSlot(null), GUEST_BAR_MS);
    return () => clearTimeout(timer);
  }, [view.slot, view.keyboard, view.mouse, show]);
  const keyboardOnly =
    grantedSlot === null && view.slot === null && view.keyboard && !view.mouse;

  const onFrameLoad = (frame: HTMLIFrameElement) => {
    input.attachFrame(frame);
    bar.attachFrame(frame);
    gamepad.attachFrame(frame);
    if (anyTouch()) hideSelkiesGamepadButton(frame);
  };

  const goFullscreen = () => {
    root.current
      ?.requestFullscreen()
      .then(() => {
        lockLandscape();
        focusStream(frameRef.current);
      })
      .catch(() => {});
  };

  return (
    <main ref={root} className="fixed inset-0 bg-black">
      {/* Смена якоря (`#shared` ↔ `#player<N>`) документ iframe не перезагружает, а Selkies читает
          его только при загрузке: новый `key` — новый iframe. */}
      <StreamFrame
        key={view.slot ?? "shared"}
        ref={frameRef}
        sessionId={view.sessionId}
        token={token}
        viewer
        slot={view.slot}
        hidden={false}
        onLoad={onFrameLoad}
      />
      {(bar.visible || grantedSlot !== null) && (
        // Клики берёт только сама плашка, а не полоса над игрой.
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 z-30 flex justify-center px-3",
            touch ? "top-14" : "top-3",
          )}
        >
          <div className="pointer-events-auto grid max-w-full gap-1 rounded-lg border border-white/15 bg-black/75 px-3 py-1.5 text-sm text-brand-text shadow-lg">
            <div className="flex items-center gap-2">
              <RightsLabel
                view={view}
                grantedSlot={grantedSlot}
                touch={touch && gamepad.on}
              />
              {!touch && !fullscreen && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 shrink-0"
                  onClick={goFullscreen}
                >
                  На весь экран
                </Button>
              )}
              {!touch && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 shrink-0"
                  onClick={onExit}
                >
                  Выйти
                </Button>
              )}
            </div>
            {keyboardOnly && (
              <p className="text-xs text-brand-text/70">
                Клавиатура общая: договоритесь, кто на каких клавишах —
                например, WASD и стрелки.
              </p>
            )}
          </div>
        </div>
      )}
      <ScreenGamepad
        gamepad={gamepad}
        frameRef={frameRef}
        {...(canFullscreen() ? { onFullscreen: goFullscreen } : {})}
      />
      {touch && !gamepad.editing && (
        <div className="pointer-events-none absolute top-3 right-3 z-30 flex items-center gap-2">
          <GamepadToggle
            gamepad={gamepad}
            onToggled={() => focusStream(frameRef.current)}
            className={iconClassName}
          />
          <Button
            variant="secondary"
            size="icon"
            aria-label="Настроить кнопки"
            className={iconClassName}
            disabled={!gamepad.landscape}
            onClick={gamepad.edit}
          >
            <SlidersHorizontal />
          </Button>
          {(fullscreen || canFullscreen()) && (
            <Button
              variant="secondary"
              size="icon"
              aria-label={
                fullscreen ? "Выйти из полного экрана" : "На весь экран"
              }
              className={iconClassName}
              onClick={() =>
                fullscreen ? void exitGameFullscreen() : goFullscreen()
              }
            >
              {fullscreen ? <Minimize /> : <Maximize />}
            </Button>
          )}
          <Button
            variant="secondary"
            size="icon"
            aria-label="Выйти"
            className={iconClassName}
            onClick={onExit}
          >
            <LogOut />
          </Button>
        </div>
      )}
      {ownerAwayStates.has(view.sessionState) && (
        <div className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center px-3">
          <p className="rounded-lg border border-white/15 bg-black/75 px-3 py-1.5 text-sm text-brand-text shadow-lg">
            Владелец отошёл — сессия может завершиться
          </p>
        </div>
      )}
    </main>
  );
}

/** `onExit` — уход со страницы без сброса cookie: heartbeat останавливает размонтирование. */
export function GuestStream({ onExit }: { onExit: () => void }) {
  const watch = useAtomValue(guestWatchAtom);
  const view = AsyncResult.isSuccess(watch) ? watch.value : null;
  const notice = view === null ? null : noticeFor(view);
  const input = useInputActivity();
  useGuestHeartbeat(
    view !== null && (notice === null || notice === STARTING),
    input.ageMs,
  );

  // Cookie гостя пропала или чужая — войти заново по ссылке.
  if (resultErrorTag(watch) === "Unauthorized")
    return <GuestNotice text="Ссылка больше не действует" />;
  if (view === null) return <FullscreenLoader />;
  if (notice !== null || view.streamToken === null)
    return (
      <GuestNotice
        text={notice ?? STARTING}
        spinner={(notice ?? STARTING) === STARTING}
      />
    );
  return (
    <GuestPlayer
      view={view}
      token={view.streamToken}
      input={input}
      onExit={onExit}
    />
  );
}
