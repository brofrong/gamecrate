// Лежит поверх трансляции в `Player` — та подключается под ним и не пересоздаётся.
import { isEgsAppId, isOwnAppId, type SessionView } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Bell, Check, ChevronRight, Monitor } from "lucide-react";
import { type Ref, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { coverUrl, heroUrl } from "@/shared/lib/gameHero";
import {
  type DownloadSample,
  type LoadingGroup,
  type LoadingStep,
  loadingGroups,
  loadingProgress,
  stageOverdue,
  waitSummary,
} from "@/features/session/loadingSteps";
import { steamDialogHint } from "@/features/session/steamDialog";
import { cn } from "@/shared/lib/utils";

/**
 * Когда пришёл текущий процент скачивания: по этому моменту `waitSummary` держит оценку
 * между сменами процента. Ref, а не state: снимок нужен в том же рендере, где сменился процент.
 */
function useDownloadSample(
  percent: number | null,
  nowServerMs: number,
): DownloadSample | undefined {
  const sample = useRef<DownloadSample | undefined>(undefined);
  if (percent === null) sample.current = undefined;
  else if (sample.current?.percent !== percent) {
    sample.current = { percent, atServerMs: nowServerMs };
  }
  return sample.current;
}

/** «Отменить» с подтверждением: случайный клик не должен обрывать долгую установку. */
function CancelButton({
  installing,
  onCancel,
}: {
  installing: boolean;
  onCancel: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="text-brand-text/60 hover:bg-white/10 hover:text-brand-text dark:hover:bg-white/10"
        >
          <ArrowLeft />
          Отменить
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {installing ? "Отменить установку?" : "Отменить запуск игры?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {installing
              ? "Установку можно будет начать заново из библиотеки."
              : "Игру можно будет запустить заново из библиотеки."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Ждать дальше</AlertDialogCancel>
          <AlertDialogAction onClick={onCancel}>Да, отменить</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function StepDot({ status }: { status: LoadingStep["status"] }) {
  if (status === "done") {
    return (
      <span className="flex size-5 flex-none items-center justify-center rounded-full bg-brand-blue text-brand-on-accent">
        <Check className="size-3" strokeWidth={3} />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "size-5 flex-none rounded-full",
        status === "now"
          ? "animate-spin border-2 border-brand-cyan border-t-transparent"
          : "border-[1.5px] border-white/25",
      )}
    />
  );
}

/** Подэтапы раскрыты только у текущей группы. */
function GroupItem({ group }: { group: LoadingGroup }) {
  return (
    <li className="flex flex-col gap-3">
      <div
        className={cn(
          "flex items-center gap-3",
          group.status === "now" && "font-semibold",
          group.status === "next" && "text-brand-text/60",
        )}
      >
        <StepDot status={group.status} />
        <span className="flex-1">{group.label}</span>
        {group.status === "now" && (
          <span className="rounded-full bg-brand-cyan/15 px-2 py-0.5 text-xs font-medium text-brand-cyan">
            сейчас
          </span>
        )}
        {group.status === "done" && group.duration !== null && (
          <span className="text-sm text-brand-text/60 tabular-nums">
            {group.duration}
          </span>
        )}
        {group.status === "next" && (
          <ChevronRight aria-hidden className="size-4 text-brand-text/40" />
        )}
      </div>
      {group.status === "now" && (
        <ol className="flex flex-col gap-3 pl-8">
          {group.steps.map((step) => (
            <li
              // Ключ без процента: строка скачивания не пересоздаётся на каждом
              // проценте — спиннер не дёргается.
              key={step.label.split(" · ")[0]}
              aria-current={step.status === "now" ? "step" : undefined}
              className={cn(
                "flex items-center gap-3",
                step.status === "now" && "font-semibold",
                step.status === "next" && "text-brand-text/60",
              )}
            >
              <StepDot status={step.status} />
              {step.label}
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

/**
 * Разрешение спрашиваем кнопкой, а не сами при входе в очередь: Safari и другие браузеры
 * разрешают запрос `Notification` только по нажатию. Видна, пока разрешение `"default"`.
 */
function NotifyWhenReady() {
  const [permission, setPermission] = useState<NotificationPermission | null>(
    () =>
      typeof Notification === "undefined" ? null : Notification.permission,
  );
  if (permission !== "default") return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => {
        if (typeof Notification === "undefined") return;
        void Notification.requestPermission()
          .then(setPermission)
          .catch(() => {});
      }}
      className="self-start border border-white/20 bg-white/10 text-brand-text/85 hover:bg-white/15 hover:text-brand-text dark:hover:bg-white/15"
    >
      <Bell />
      Сообщить, когда подойдёт очередь
    </Button>
  );
}

export function LoadingScreen({
  view,
  msInStage,
  nowServerMs,
  onCancel,
  onReveal,
  previewRef,
  higherTariffExists = false,
  waitingPrevious = false,
}: {
  view: SessionView;
  /** Для полоски, если у этапа нет отметки в `timing`. */
  msInStage: number;
  /** Часы браузера с поправкой по `timing.serverNow`. */
  nowServerMs: number;
  /** Тот же `session.stop`, что и выход из игры. */
  onCancel: () => void;
  /** Нет — трансляции ещё нет или рано предлагать (`revealDue`): кнопки нет. */
  onReveal: (() => void) | undefined;
  /** Место, поверх которого `Player` кладёт уменьшенную трансляцию; есть вместе с `onReveal`. */
  previewRef?: Ref<HTMLButtonElement>;
  /** Есть открытый тариф с приоритетом очереди выше (`hasHigherTariff`); подсказка только в `queued`. */
  higherTariffExists?: boolean;
  /** Ждём конца прошлой сессии игрока; `view` тогда синтетическая `queued`. */
  waitingPrevious?: boolean;
}) {
  // CDN не ответил — тёмный фон бренда без значка битой картинки. У EGS (искусственный appId)
  // картинки нет вовсе: `heroUrl`/`coverUrl` — `null`.
  const [backdropOk, setBackdropOk] = useState(true);
  const [coverOk, setCoverOk] = useState(true);
  const backdrop = heroUrl(view.appId);
  const cover = coverUrl(view.appId);
  const groups = loadingGroups(view, nowServerMs, { waitingPrevious });
  const downloadSample = useDownloadSample(
    view.state === "installing" && view.installStage === "downloading"
      ? view.installPercent
      : null,
    nowServerMs,
  );
  const wait = waitSummary(view, nowServerMs, downloadSample);
  const progress = loadingProgress(view, msInStage, nowServerMs, {
    waitingPrevious,
  });
  // Без `timing` этапа не знаем — подсказка про QR весь `starting`. У своей игры и EGS входа в Steam нет.
  const qrHint =
    !isOwnAppId(view.appId) &&
    !isEgsAppId(view.appId) &&
    view.state === "starting" &&
    (view.stage === "login" || view.timing === null);
  const slowHint = view.stage !== "login" && stageOverdue(view, nowServerMs);
  // Открытое окно Steam заменяет обычные подсказки своей.
  const steamDialog = view.steamDialog;

  return (
    <section
      aria-label="Загрузка игры"
      className="absolute inset-0 z-20 overflow-y-auto bg-brand-bg text-brand-text"
    >
      <div aria-hidden className="absolute inset-0 overflow-hidden">
        {backdropOk && backdrop !== null && (
          <img
            src={backdrop}
            alt=""
            onError={() => setBackdropOk(false)}
            className="absolute -inset-5 size-[calc(100%+2.5rem)] max-w-none object-cover blur-[14px] saturate-[1.2]"
          />
        )}
        <div className="absolute inset-0 bg-brand-bg/70" />
      </div>

      <div className="relative flex min-h-full flex-col">
        <header className="flex items-start justify-between gap-4 p-3 sm:p-4">
          <CancelButton
            installing={view.state === "installing"}
            onCancel={onCancel}
          />
          {onReveal && (
            // На широком окне колонка не занимает высоту: обложка и этапы остаются по центру.
            <div className="flex w-44 flex-col items-end gap-2 text-right sm:w-85 min-[1500px]:absolute min-[1500px]:top-4 min-[1500px]:right-4">
              {steamDialog && (
                <p className="text-sm font-semibold text-brand-cyan">
                  Steam ждёт вашего ответа
                </p>
              )}
              {/* Iframe поверх — `inert`: клик по картинке попадает сюда. С клавиатуры то же
                  делает «Показать экран» ниже. */}
              <button
                ref={previewRef}
                type="button"
                aria-label="Открыть трансляцию"
                tabIndex={-1}
                onClick={onReveal}
                className={cn(
                  "aspect-video w-full cursor-pointer rounded-lg bg-black ring-1",
                  steamDialog ? "ring-2 ring-brand-cyan" : "ring-white/20",
                )}
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={onReveal}
                className={cn(
                  "border",
                  steamDialog
                    ? "border-transparent bg-brand-gradient text-brand-on-accent hover:brightness-110 hover:text-brand-on-accent"
                    : "border-white/20 bg-white/10 text-brand-text/85 hover:bg-white/15 hover:text-brand-text dark:hover:bg-white/15",
                )}
              >
                <Monitor />
                Показать экран
              </Button>
              {steamDialog && (
                <p className="text-xs text-brand-text/60">
                  {steamDialogHint(steamDialog.title)}
                </p>
              )}
              {/* Подсказка про QR остаётся и при открытом окне Steam: обычно это и есть окно
                  входа. slowHint и qrHint не пересекаются — `!steamDialog` у QR не нужен. */}
              {!steamDialog && slowHint && (
                <p className="text-sm font-medium text-brand-cyan">
                  Дольше обычного — загляните на экран
                </p>
              )}
              {qrHint && (
                <p className="text-xs text-brand-text/60">
                  Если появилось окно входа Steam — отсканируйте QR-код в
                  мобильном приложении Steam
                </p>
              )}
            </div>
          )}
        </header>

        <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 pt-2 pb-10 sm:flex-row sm:gap-10 sm:px-10">
          {coverOk && cover !== null && (
            <img
              src={cover}
              alt=""
              onError={() => setCoverOk(false)}
              className="aspect-[2/3] w-36 flex-none rounded-lg object-cover shadow-[0_8px_30px_rgba(0,0,0,0.6)] sm:h-[min(60vh,28rem)] sm:w-auto"
            />
          )}
          <div className="flex w-full max-w-md flex-col gap-5">
            <h1 className="text-2xl font-bold sm:text-3xl">{view.gameName}</h1>
            {wait && (
              <div className="-mt-2 flex flex-col gap-0.5">
                <p className="text-lg font-semibold tabular-nums">
                  {wait.left}
                </p>
                <p className="text-sm text-brand-text/60 tabular-nums">
                  {wait.waited}
                </p>
              </div>
            )}
            <ol className="flex flex-col gap-3">
              {groups.map((group) => (
                <GroupItem key={group.key} group={group} />
              ))}
            </ol>
            <div
              role="progressbar"
              aria-label="Загрузка"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
              className="h-1 overflow-hidden rounded-full bg-white/12"
            >
              <div
                className="h-full rounded-full bg-linear-to-r from-brand-cyan via-brand-blue to-brand-violet transition-[width] duration-1000 ease-linear"
                style={{ width: `${progress * 100}%` }}
              />
            </div>
            {view.state === "installing" && (
              <p className="text-sm text-brand-text/60">
                Время установки не входит в игровое
              </p>
            )}
            {view.state === "queued" && (
              <div className="flex flex-col items-start gap-2">
                {higherTariffExists && (
                  <Link
                    to="/app/plans"
                    className="text-sm text-brand-cyan underline-offset-2 hover:underline"
                  >
                    В тарифе выше очередь короче
                  </Link>
                )}
                <NotifyWhenReady />
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
