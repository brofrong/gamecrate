// Сцена запущенной игры: на «Моих играх» — во весь верх страницы, при прокрутке и в других
// разделах — полоса. Без сессии на «Моих играх» здесь последняя игра с «Играть».
import {
  type GameView,
  isTerminalSessionState,
  noServerReason,
  type RecentEntry,
  type SessionView,
} from "@cg/rpc";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext, useEffect, useRef, useState } from "react";
import { useGameAction } from "@/features/library/game/useGameAction";
import { gameAtom, recentAtom } from "@/features/library/rpc";
import { StageArt } from "@/features/library/stage/StageArt";
import { stageImages } from "@/features/library/stage/stageImages";
import {
  type StageRefs,
  useStageMotion,
} from "@/features/library/stage/useStageMotion";
import { formatPlanMinutes } from "@/features/plans";
import { accountPlanAtom } from "@/features/plans/rpc";
import {
  playLabel,
  type SessionCard,
  usePlaySession,
  useSessionCard,
  useStopSession,
} from "@/features/session";
import { formatRelativeDate } from "@/shared/lib/formatTime";
import { usePolling } from "@/shared/lib/usePolling";
import { cn } from "@/shared/lib/utils";

const noGameAtom = Atom.make<Atom.Type<ReturnType<typeof gameAtom>>>(
  AsyncResult.initial(),
);

const PLAN_POLL_MS = 60_000;

/** Сколько «Завершить» ждёт второго нажатия. */
const SURE_MS = 3_000;

const toneDot: Record<SessionCard["tone"], string> = {
  live: "bg-[#3ddc97] text-[#3ddc97] stage-pulse",
  busy: "bg-[#ffd166] text-[#ffd166] stage-pulse",
  alert: "bg-[#ff7a6b] text-[#ff7a6b] stage-pulse",
  muted: "bg-white/50",
};

const openClassName =
  "grid size-full place-items-center overflow-hidden rounded-2xl bg-white px-2 font-bold whitespace-nowrap text-[#0b0d16] transition-colors hover:bg-[#dfe9ff] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-60";

type Content =
  | { readonly kind: "session"; readonly view: SessionView }
  | { readonly kind: "last"; readonly entry: RecentEntry }
  /** Ещё не знаем, что показать: место держим, чтобы страница не прыгнула. */
  | { readonly kind: "pending" };

const sameKind = (content: Content | null) => content?.kind ?? "none";

/** Не «играли» и без минут: в недавние попадает и сессия, которая не дождалась очереди. */
const lastPlayed = (entry: RecentEntry): string =>
  `Запускали ${formatRelativeDate(entry.lastPlayedAt, new Date())}`;

/** На полосе телефона помещается только первое слово. */
function ButtonText({ children }: { children: string }) {
  return (
    <>
      <span className="group-data-[compact=true]/stage:hidden">{children}</span>
      <span
        aria-hidden
        className="hidden group-data-[compact=true]/stage:block"
      >
        {children.split(" ")[0]}
      </span>
    </>
  );
}

/** «Завершить» со второго нажатия: первое легко сделать случайно, а прогресс игры не вернуть. */
function StopButton({
  label,
  stopping,
  onStop,
}: {
  label: string;
  stopping: boolean;
  onStop: () => void;
}) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const timer = setTimeout(() => setSure(false), SURE_MS);
    return () => clearTimeout(timer);
  }, [sure]);

  return (
    <button
      type="button"
      disabled={stopping}
      onClick={() => {
        if (!sure) {
          setSure(true);
          return;
        }
        setSure(false);
        onStop();
      }}
      className={cn(
        "grid size-full place-items-center overflow-hidden rounded-2xl px-2 font-semibold whitespace-nowrap text-white transition-colors focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-60",
        sure
          ? "bg-[#d6373d] hover:bg-[#e5484d]"
          : "bg-(--stage-button) hover:brightness-125",
      )}
    >
      {sure ? "Точно?" : label}
    </button>
  );
}

/** Запуск последней игры — те же правила, что на её странице. */
function LastGameButton({
  entry,
  game,
  failed,
  gameAction,
}: {
  entry: RecentEntry;
  game: GameView | undefined;
  failed: boolean;
  gameAction: ReturnType<typeof useGameAction>;
}) {
  const { action } = gameAction;
  if (failed || (game !== undefined && action === null)) {
    return (
      <Link
        to="/app/game/$appId"
        params={{ appId: entry.appId }}
        className={openClassName}
      >
        Открыть
      </Link>
    );
  }
  const label = playLabel(game?.cloud ?? entry.cloud);
  const play = action?.kind === "play" ? action : null;
  return (
    <button
      type="button"
      aria-label={`${label}: ${entry.name}`}
      disabled={play === null || play.pending || play.disabled}
      onClick={() => play?.onPlay()}
      className={openClassName}
    >
      {play?.pending ? "Запускаем…" : label}
    </button>
  );
}

export function GameStage({
  page,
}: {
  /** Путь раздела; на `/app` сцена развёрнута. */
  page: string;
}) {
  const home = page === "/app" || page === "/app/";
  const { active, activeSession, play } = usePlaySession();
  const recent = useAtomValue(recentAtom);
  const registry = useContext(RegistryContext);
  const plan = useAtomValue(accountPlanAtom);
  const { stoppingId, stop } = useStopSession();

  const session =
    activeSession && !isTerminalSessionState(activeSession.state)
      ? activeSession
      : null;
  const last = AsyncResult.isSuccess(recent) ? recent.value[0] : undefined;
  const waiting =
    AsyncResult.isInitial(active) ||
    (AsyncResult.isSuccess(active) && AsyncResult.isInitial(recent));
  const content: Content | null =
    session !== null
      ? { kind: "session", view: session }
      : !home
        ? null
        : waiting
          ? { kind: "pending" }
          : last !== undefined && AsyncResult.isSuccess(active)
            ? { kind: "last", entry: last }
            : null;

  // Уходящая сцена до конца анимации показывает то же, что показывала.
  const kept = useRef<Content | null>(content);
  if (content !== null) kept.current = content;
  const shown = content ?? kept.current;

  // Сыгранная только что игра должна стать последней и, если её скачали, уже установленной.
  const playedAppId = useRef<number | null>(null);
  useEffect(() => {
    if (session === null && playedAppId.current !== null) {
      registry.refresh(recentAtom);
      registry.refresh(gameAtom(playedAppId.current));
    }
    playedAppId.current = session?.appId ?? null;
  }, [session, registry]);

  // Остаток часов стоит рядом с идущим таймером, а сам меняется только на сервере.
  const playing = session !== null;
  useEffect(() => {
    registry.refresh(accountPlanAtom);
  }, [playing, registry]);
  usePolling(accountPlanAtom, PLAN_POLL_MS, playing);

  const appId =
    shown?.kind === "session"
      ? shown.view.appId
      : shown?.kind === "last"
        ? shown.entry.appId
        : null;
  const gameResult = useAtomValue(
    appId === null ? noGameAtom : gameAtom(appId),
  );
  const game = AsyncResult.isSuccess(gameResult) ? gameResult.value : undefined;
  const gameAction = useGameAction(
    shown?.kind === "last" ? game : undefined,
    play,
  );
  const card = useSessionCard(shown?.kind === "session" ? shown.view : null);

  const label =
    card?.label ??
    (shown?.kind === "last"
      ? gameAction.action?.kind === "unavailable"
        ? noServerReason
        : lastPlayed(shown.entry)
      : "");
  const name =
    shown?.kind === "session"
      ? shown.view.gameName
      : shown?.kind === "last"
        ? shown.entry.name
        : "";
  const remaining = AsyncResult.isSuccess(plan)
    ? plan.value.remainingMinutes
    : null;
  const hint =
    card?.hint ??
    (card?.tone === "live" && remaining !== null ? (
      <>
        осталось {formatPlanMinutes(remaining)}
        <span className="group-data-[phone=true]/stage:hidden"> по тарифу</span>
      </>
    ) : null);

  const slot = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLDivElement>(null);
  const meta = useRef<HTMLDivElement>(null);
  const value = useRef<HTMLDivElement>(null);
  const open = useRef<HTMLDivElement>(null);
  const stopRef = useRef<HTMLDivElement>(null);
  const [refs] = useState<StageRefs>(() => ({
    slot,
    frame,
    label: labelRef,
    title,
    meta,
    value,
    open,
    stop: stopRef,
  }));
  useStageMotion(refs, {
    page,
    target: {
      idle: shown?.kind === "session" ? 0 : 1,
      strip: home ? 0 : 1,
      shown: content === null ? 0 : 1,
    },
    longStop: (card?.stop?.length ?? 0) > 10,
    label: `${sameKind(content)}:${label}:${card?.value?.length ?? 0}`,
  });

  const textClassName =
    "absolute top-0 left-0 origin-top-left whitespace-nowrap";

  return (
    <>
      <div className="sticky z-30 -mb-6 h-0">
        <section
          ref={frame}
          aria-label={
            shown?.kind === "session" ? "Запущенная игра" : "Последняя игра"
          }
          aria-hidden={content === null}
          inert={content === null}
          data-testid="game-stage"
          className={cn(
            "group/stage absolute inset-x-0 top-0 isolate overflow-hidden rounded-[22px] bg-[#13161d] will-change-[height] md:rounded-[26px]",
            shown?.kind === "session" &&
              (card?.tone === "alert"
                ? "shadow-[0_0_48px_#ff7a6b80]"
                : "shadow-[0_0_48px_rgb(var(--brand-accent-2-rgb)/.5)]"),
            shown?.kind === "pending" && "motion-safe:animate-pulse",
          )}
        >
          {appId !== null && (
            <StageArt
              key={appId}
              images={stageImages(appId, game)}
              fill={card?.fill ?? null}
            />
          )}
          <div
            ref={labelRef}
            aria-live="polite"
            className={cn(
              textClassName,
              "flex items-center gap-2.5 text-lg leading-[22px]",
              card === null ? "font-medium text-[#d5daf0]" : "font-bold",
            )}
          >
            {card !== null && (
              <span
                aria-hidden
                className={cn("size-[11px] rounded-full", toneDot[card.tone])}
              />
            )}
            {label}
          </div>
          <div ref={title} className={textClassName}>
            <h2 className="truncate text-[50px] leading-[56px] font-extrabold tracking-[-.02em]">
              {appId === null ? (
                name
              ) : (
                <Link to="/app/game/$appId" params={{ appId }}>
                  {name}
                </Link>
              )}
            </h2>
          </div>
          <div
            ref={meta}
            className={cn(
              textClassName,
              "flex items-baseline gap-4 text-sm text-[#e3e7f8] md:gap-5 md:text-base",
            )}
          >
            {card !== null && card.value !== null && (
              <span className="font-mono text-2xl font-bold text-white tabular-nums md:text-[30px] md:leading-[38px]">
                {card.value}
              </span>
            )}
            {hint !== null && <span className="truncate">{hint}</span>}
          </div>
          <div ref={value} aria-hidden className={textClassName}>
            <span className="flex -translate-x-full items-center gap-2 font-mono text-[22px] leading-7 font-bold tabular-nums group-data-[phone=true]/stage:translate-x-0 group-data-[phone=true]/stage:text-sm group-data-[phone=true]/stage:leading-5">
              {card !== null && (
                <span
                  className={cn(
                    "hidden size-2 rounded-full group-data-[phone=true]/stage:block",
                    toneDot[card.tone],
                  )}
                />
              )}
              {card?.value}
            </span>
          </div>
          <div ref={open} className="absolute top-0 left-0">
            {card?.open && (
              <button
                type="button"
                aria-label={card.open}
                onClick={play.onResume}
                className={openClassName}
              >
                <ButtonText>{card.open}</ButtonText>
              </button>
            )}
            {shown?.kind === "last" && (
              <LastGameButton
                entry={shown.entry}
                game={game}
                failed={AsyncResult.isFailure(gameResult)}
                gameAction={gameAction}
              />
            )}
          </div>
          <div ref={stopRef} className="absolute top-0 left-0">
            {card?.stop && shown?.kind === "session" && (
              <StopButton
                label={card.stop}
                stopping={stoppingId === shown.view.id}
                onStop={() => stop(shown.view.id)}
              />
            )}
          </div>
          {card !== null && card.tone !== "muted" && (
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_3px_var(--brand-accent)]",
                card.tone === "alert" && "shadow-[inset_0_0_0_3px_#ff7a6b]",
              )}
            />
          )}
        </section>
      </div>
      <div ref={slot} aria-hidden />
      {gameAction.dialog}
    </>
  );
}
