// Гость после входа по ссылке (спека «Ссылка на сессию» §8, §9): стрим зрителя во весь экран
// (iframe `/stream/<id>/?token=<свой>#shared`, у гостя с местом геймпада — `#player<N>`; без
// моста настроек `selkiesBridge`: гость настройки не шлёт), плашка сверху, гаснущая через 4 с
// без движения мыши, и экраны без стрима. Состояние — поток `share.watchGuest` своего сокета
// (`GuestApi`): компонент монтируется только после успешного входа, когда cookie `cg_guest` уже
// стоит. Пока стрим идёт — heartbeat раз в 5 с с `inputAgeMs`.
import {
  isTerminalSessionState,
  maxInputAgeMs,
  type SessionState,
  type ShareGuestView,
} from "@cg/rpc";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { Eye, Gamepad2, Keyboard, LoaderCircle, Mouse } from "lucide-react";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBrand } from "@/brands";
import { FullscreenLoader } from "@/components/FullscreenLoader";
import { StreamFrame } from "@/components/Player";
import { Button } from "@/components/ui/button";
import { focusStream, useIsFullscreen } from "@/lib/fullscreen";
import { type InputActivity, useInputActivity } from "@/lib/inputActivity";
import { resultErrorTag } from "@/shared/rpc";
import { guestHeartbeatAtom, guestWatchAtom } from "./GuestApi";

/** Период heartbeat гостя (онлайн — моложе 15 с). */
export const GUEST_HEARTBEAT_MS = 5_000;

/** Через сколько без движения мыши гаснет плашка; столько же держится плашка о смене прав. */
export const GUEST_BAR_MS = 4_000;

/** Состояния, в которых гостю показывается стрим (если он готов). */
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

/** Экран гостя без стрима: текст по центру, ссылка на лендинг витрины внизу. */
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

/** Какой экран без стрима показать по представлению гостя; `null` — стрим. */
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

/**
 * Heartbeat раз в `GUEST_HEARTBEAT_MS`, пока `enabled`, и сразу при включении. Выключили
 * (выгнан, ссылка отозвана, сессия кончилась) или ушли со страницы («Выйти») — не шлётся.
 */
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

/**
 * Мышь захвачена (pointer lock в игре — гость с клавиатурой и мышью): `pointermove` идёт
 * непрерывно от любого движения, плашку он не показывает. Смотрим и документ iframe, и страницу.
 */
const pointerLocked = (doc: Document) =>
  doc.pointerLockElement != null || document.pointerLockElement != null;

/**
 * Видна ли плашка: после монтирования и каждого движения мыши (в странице и в документе iframe,
 * кроме захваченной мыши — `pointerLocked`) — `GUEST_BAR_MS`, потом гаснет. Возвращает видимость, «показать сейчас» и подписку на документ
 * загруженного iframe (мышь над игрой до страницы не доходит).
 */
function useBarVisible() {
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
      if (!pointerLocked(document)) show();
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
          if (!pointerLocked(doc)) show();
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

/** Текст и значок плашки гостя по его правам. */
function RightsLabel({
  view,
  grantedSlot,
}: {
  view: ShareGuestView;
  grantedSlot: number | null;
}) {
  const slot = grantedSlot ?? view.slot;
  if (slot !== null) {
    // У гостя с местом геймпада могут быть ЕЩЁ клавиатура (общая, задача «общая
    // клавиатура») и/или мышь (контракт: `mouse` ⇒ `keyboard`) — спека §6 требует
    // показывать гостю ВСЕ его права, а не только геймпад (находка F5).
    const extra = view.mouse
      ? " · у вас ещё клавиатура и мышь"
      : view.keyboard
        ? " · у вас ещё клавиатура"
        : "";
    const base =
      grantedSlot !== null
        ? `Вам дали геймпад: вы игрок ${slot}`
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
  // Мышь на стороне Selkies всегда несёт клавиатуру (см. контракт задачи 5), поэтому держателю
  // мыши — «клавиатура и мышь», даже если его `keyboard` в данных сам по себе ложен.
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

/** Стрим гостя во весь экран с плашкой сверху. */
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
  const bar = useBarVisible();
  const { show } = bar;
  const fullscreen = useIsFullscreen();

  // Смена прав — плашка снова на `GUEST_BAR_MS`; выдали место — «Вам дали геймпад» на то же время.
  // Три поля раздельно (не `keyboard || mouse`): текст плашки и подсказка различают «только
  // клавиатура» от «клавиатура и мышь» — забрали мышь, оставив клавиатуру (или наоборот), и это
  // тоже смена, а при `keyboard || mouse` она была бы не замечена.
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
  // Только клавиатура (без мыши и без места геймпада) — под плашкой подсказка про общий доступ.
  const keyboardOnly =
    grantedSlot === null && view.slot === null && view.keyboard && !view.mouse;

  const onFrameLoad = (frame: HTMLIFrameElement) => {
    input.attachFrame(frame);
    bar.attachFrame(frame);
  };

  const goFullscreen = () => {
    root.current
      ?.requestFullscreen()
      .then(() => focusStream(frameRef.current))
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
        // Сквозной контейнер: клики берёт только сама плашка, а не полоса над игрой.
        <div className="pointer-events-none absolute inset-x-0 top-3 z-30 flex justify-center px-3">
          <div className="pointer-events-auto grid max-w-full gap-1 rounded-lg border border-white/15 bg-black/75 px-3 py-1.5 text-sm text-brand-text shadow-lg">
            <div className="flex items-center gap-2">
              <RightsLabel view={view} grantedSlot={grantedSlot} />
              {!fullscreen && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 shrink-0"
                  onClick={goFullscreen}
                >
                  На весь экран
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                className="h-7 shrink-0"
                onClick={onExit}
              >
                Выйти
              </Button>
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

/**
 * Гость после входа: поток `share.watchGuest` → стрим или экран без стрима. `onExit` — «Выйти»
 * (cookie остаётся, просто уход со страницы: размонтирование останавливает heartbeat).
 */
export function GuestStream({ onExit }: { onExit: () => void }) {
  const watch = useAtomValue(guestWatchAtom);
  const view = AsyncResult.isSuccess(watch) ? watch.value : null;
  const notice = view === null ? null : noticeFor(view);
  const input = useInputActivity();
  // Гость ещё в сессии (стрим или «запускается»): выгнанный, после отзыва ссылки и конца сессии
  // heartbeat не шлёт.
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
