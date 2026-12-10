// Heartbeat `queueOnly` с любой страницы сайта держит игрока в очереди (сервер учитывает его
// только в `queued`). Сигнал и уведомление — только при `queued → запуск`: `ended`/`failed`
// (таймаут очереди, отмена в другой вкладке) и `installing` — не «сервер готов». Разрешение на
// уведомления спрашивает кнопка на экране загрузки: Safari разрешает запрос только по нажатию.
// `activeSessionAtom` — живой поток: после конца сессии сервер сам пришлёт `null` или новую.
// В приложении уведомление системное, без запроса разрешения, и не только при скрытом окне, но и
// когда игрок в другой программе.
import {
  isTerminalSessionState,
  type SessionState,
  type SessionView,
} from "@cg/rpc";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef } from "react";
import { desktopNotify, isDesktop } from "@/shared/lib/desktop";
import { useDesktopStatusMirror } from "@/features/session/desktopStatus";
import { meAtom } from "@/features/auth/rpc";
import {
  activeSessionAtom,
  heartbeatAtom,
  sessionWatchAtom,
} from "@/features/session/rpc";

const QUEUE_HEARTBEAT_MS = 5_000;

export const queueReadyNotification = "Сервер готов — возвращайтесь в игру";

export function playQueueChime(): void {
  try {
    const ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!ctor) return;
    const ctx = new ctor();
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.frequency.value = 880;
    gain.gain.value = 0.2;
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start();
    oscillator.stop(ctx.currentTime + 0.3);
    oscillator.onended = () => void ctx.close();
  } catch {
    // Окружение без WebAudio (или он бросил) — тихо пропускаем, игру не ломаем.
  }
}

/** Без уже данного разрешения не спрашивает: запрос возможен только по нажатию. */
export function notifyQueueReady(): void {
  try {
    if (typeof Notification === "undefined") return;
    if (Notification.permission !== "granted") return;
    new Notification(queueReadyNotification);
  } catch {
    // `Notification` может бросать в некоторых окружениях — не мешаем игре.
  }
}

/** `installing` не входит: после установки сессия вернётся в очередь. */
const queueClearedStates: ReadonlySet<SessionState> = new Set([
  "starting",
  "playing",
  "idle_warning",
]);

/** Импульс: `true` ровно на рендер перехода, на следующем с тем же состоянием — снова `false`. */
export function useLeftQueue(state: SessionState | undefined): boolean {
  const prev = useRef<SessionState | undefined>(undefined);
  const left =
    prev.current === "queued" &&
    state !== undefined &&
    queueClearedStates.has(state);
  useEffect(() => {
    prev.current = state;
  });
  return left;
}

function useQueueHeartbeat(sessionId: string, enabled: boolean): void {
  const send = useAtomSet(heartbeatAtom, { mode: "promiseExit" });
  useEffect(() => {
    if (!enabled) return;
    const beat = () =>
      void send({ payload: { sessionId, inputAgeMs: 0, queueOnly: true } });
    beat();
    const timer = setInterval(beat, QUEUE_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [sessionId, send, enabled]);
}

function QueueWatcherActive({ sessionId }: { sessionId: string }) {
  const watch = useAtomValue(sessionWatchAtom(sessionId));
  const view = Option.getOrUndefined(AsyncResult.value(watch));
  const terminal = view !== undefined && isTerminalSessionState(view.state);
  useQueueHeartbeat(sessionId, !terminal);
  const left = useLeftQueue(view?.state);

  useDesktopStatusMirror(view);

  const gameName = view?.gameName ?? "";
  useEffect(() => {
    if (!left) return;
    if (isDesktop()) {
      // окно в трее, свёрнуто или за другой программой
      if (!document.hidden && document.hasFocus()) return;
      playQueueChime();
      void desktopNotify(queueReadyNotification, gameName);
      return;
    }
    if (!document.hidden) return;
    playQueueChime();
    notifyQueueReady();
  }, [left, gameName]);

  return null;
}

/** Монтируется в `__root.tsx`; гостю `session.watchActive` не нужен. */
export function QueueWatcher() {
  const me = useAtomValue(meAtom);
  if (!AsyncResult.isSuccess(me)) return null;
  return <QueueWatcherSignedIn />;
}

function QueueWatcherSignedIn() {
  const active = useAtomValue(activeSessionAtom);
  const session: SessionView | null = AsyncResult.isSuccess(active)
    ? active.value
    : null;
  if (session === null) return null;
  // `key`: иначе новая сессия унаследует «предыдущее состояние» старой в `useLeftQueue`.

  return <QueueWatcherActive key={session.id} sessionId={session.id} />;
}
