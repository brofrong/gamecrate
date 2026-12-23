// Что сцена «Моих игр» говорит о сессии. Состояния и заливка — те же, что у экрана загрузки, чтобы
// два экрана не противоречили друг другу.
import { isFinishing, type SessionView } from "@cg/rpc";
import { formatClock } from "@/shared/lib/formatTime";
import { formatCountdown } from "@/features/session/IdlePrompt";
import { LIMIT_WARN_MS } from "@/features/session/LimitWarning";
import {
  currentStepLabel,
  type DownloadSample,
  loadingProgress,
  showsLoading,
  waitLeft,
} from "@/features/session/loadingSteps";
import { queueParts } from "@/features/session/queueText";

export type SessionCard = {
  readonly tone: "live" | "busy" | "alert" | "muted";
  readonly label: string;
  /** Крупно: таймер, отсчёт или оценка; `null` — сказать нечего. */
  readonly value: string | null;
  readonly hint: string | null;
  /** Доля заливки 0…1; `null` — игра не загружается. */
  readonly fill: number | null;
  /** Подпись главной кнопки. */
  readonly open: string | null;
  readonly stop: string | null;
};

export type SessionClock = {
  readonly nowServerMs: number;
  /** Сколько прошло с получения `view`: `playedSeconds` верен на тот момент. */
  readonly sinceReceivedMs: number;
  readonly sample?: DownloadSample | undefined;
};

const finishing: SessionCard = {
  tone: "muted",
  label: "Завершается…",
  value: null,
  hint: null,
  fill: null,
  open: null,
  stop: null,
};

function loadingCard(view: SessionView, clock: SessionClock): SessionCard {
  const { nowServerMs, sinceReceivedMs, sample } = clock;
  const base = {
    tone: "busy",
    value: waitLeft(view, nowServerMs, sample),
    fill: loadingProgress(view, sinceReceivedMs, nowServerMs),
    open: "Открыть загрузку",
    stop: "Завершить",
  } as const;
  if (view.state === "installing") {
    return {
      ...base,
      // Пока время не посчитано, в полосе был бы пустой угол.
      value:
        base.value ??
        (view.installStage === "downloading" && view.installPercent !== null
          ? `${view.installPercent} %`
          : null),
      label: "Устанавливается",
      hint: currentStepLabel(view),
    };
  }
  if (view.steamDialog !== null) {
    // О самом вопросе Steam скажет экран загрузки: здесь важно только, что без игрока не начнётся.
    return {
      ...base,
      tone: "alert",
      label: "Игра ждёт вас",
      value: null,
      hint: null,
      open: "Играть",
    };
  }
  return { ...base, label: "Запускается", hint: currentStepLabel(view) };
}

export function sessionCard(
  view: SessionView,
  clock: SessionClock,
): SessionCard {
  if (isFinishing(view)) return finishing;
  const { nowServerMs, sinceReceivedMs } = clock;

  if (view.state === "queued") {
    const queue =
      view.queue === null
        ? null
        : queueParts(view.queue, new Date(nowServerMs));
    return {
      tone: "busy",
      label: "В очереди",
      value:
        queue?.eta ?? (view.queue === null ? null : `${view.queue.position}-й`),
      hint: queue?.place ?? "Ждём свободный сервер",
      fill: null,
      open: "Открыть",
      stop: "Выйти из очереди",
    };
  }
  // `playing` приходит раньше окна игры — тогда это ещё загрузка.
  if (showsLoading(view, false)) return loadingCard(view, clock);

  const open = "Вернуться в игру";
  const stop = "Завершить";
  if (view.idleDeadline !== null) {
    const left = Date.parse(view.idleDeadline) - nowServerMs;
    return {
      tone: "alert",
      label: "Игра скоро закроется",
      value: `через ${formatCountdown(left)}`,
      hint: "Вас долго не было. Вернитесь, чтобы не потерять прогресс",
      fill: null,
      open,
      stop,
    };
  }
  if (view.limit !== null) {
    const left = Date.parse(view.limit.deadline) - nowServerMs;
    if (left <= LIMIT_WARN_MS) {
      return {
        tone: "alert",
        label:
          view.limit.reason === "minutes"
            ? "Часы заканчиваются"
            : "Сессия скоро закончится",
        value: `через ${formatCountdown(left)}`,
        hint: "Вернитесь и сохранитесь",
        fill: null,
        open,
        stop,
      };
    }
  }
  const paused = view.state === "disconnected";
  return {
    tone: paused ? "busy" : "live",
    label: paused ? "Игра на паузе" : "Игра запущена",
    // На паузе минуты не идут — таймер стоит.
    value: formatClock(
      view.playedSeconds + (paused ? 0 : sinceReceivedMs / 1000),
    ),
    hint: null,
    fill: null,
    open,
    stop,
  };
}

/** Подпись на плитке игры, у которой идёт сессия. */
export function sessionBadge(view: SessionView): string {
  if (isFinishing(view)) return "Завершается";
  if (view.state === "queued") return "В очереди";
  if (view.state === "installing") return "Устанавливается";
  return showsLoading(view, false) ? "Запускается" : "Запущена";
}
