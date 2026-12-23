// `/session/$id`: экран игры. Состояние — поток `session.watch`; пока страница открыта и
// сессия активна — heartbeat каждые 5 с с `inputAgeMs` (мс с последнего ввода).
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { isTerminalSessionState, maxInputAgeMs } from "@cg/rpc";
import { createRoute, useNavigate } from "@tanstack/react-router";
import { Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useEffect, useState } from "react";
import { useBrand } from "@/brands";
import { FullscreenLoader } from "@/shared/ui/FullscreenLoader";
import {
  Player,
  SessionMissing,
  type StopCall,
  stopSession,
  useDesktopGameStatus,
  useInputActivity,
  useSessionWindows,
  useStreamReport,
  earlierTodaySeconds,
  reportStartError,
  useStreamSettings,
} from "@/features/session";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import {
  AchievementToast,
  usePlayReport,
  useSiteEvent,
} from "@/features/achievements";
import { useShare } from "@/features/share";
import { Button } from "@/shared/ui/button";
import { homePath } from "@/shared/lib/desktop";
import { showHigherTariffHint } from "@/features/plans";
import { useStalled } from "@/shared/lib/useStalled";
import { authGuard, isUnauthorized } from "@/features/auth";
import { meAtom } from "@/features/auth/rpc";
import { accountPlanAtom } from "@/features/plans/rpc";
import { timeSummaryAtom } from "@/features/time/rpc";
import { currentMonth } from "@/shared/lib/formatTime";
import {
  heartbeatAtom,
  sessionWatchAtom,
  startSessionArgs,
  startSessionAtom,
  stopSessionAtom,
} from "@/features/session/rpc";
import { errorTag, resultErrorTag } from "@/shared/rpc";
import { rootRoute } from "./__root";

/** Период heartbeat (сервер ждёт не реже чем раз в 30 с). */
export const HEARTBEAT_MS = 5_000;

/**
 * Нужна, например, на «Готово» экрана QR после пропавшего входа. Зависимости подаются явно,
 * чтобы тест обошёлся без рендера маршрута: его атомы `features/session/rpc` открывают
 * настоящий сокет.
 */
export const playAgain = async (
  appId: number,
  deps: {
    readonly start: (
      args: ReturnType<typeof startSessionArgs>,
    ) => Promise<Exit.Exit<{ readonly id: string }, { readonly _tag: string }>>;
    readonly navigate: (to: {
      readonly to: "/session/$id";
      readonly params: { readonly id: string };
    }) => void;
  },
): Promise<void> => {
  const exit = await deps.start(startSessionArgs(appId));
  if (Exit.isSuccess(exit)) {
    deps.navigate({ to: "/session/$id", params: { id: exit.value.id } });
    return;
  }
  // Те же тексты, что у «Играть» в библиотеке.
  reportStartError(errorTag(exit.cause));
};

/**
 * Мгновенный выход: в библиотеку, не дожидаясь `session.stop`. Сцена активной сессии (живой поток
 * `activeSessionAtom`) сама покажет «Завершается…». Зависимости явные по той же причине, что у
 * `playAgain`.
 */
export const exitSession = (
  sessionId: string,
  deps: {
    readonly stop: StopCall;
    readonly navigate: (to: { readonly to: "/app" }) => void;
  },
): void => {
  deps.navigate({ to: "/app" });
  void stopSession(sessionId, deps.stop);
};

/** Пауза перед переподпиской на `session.watch` после обрыва сокета. */
const RESUBSCRIBE_MS = 2_000;

/** `SessionNotFound` — сессия закончилась или чужая: больше не шлём. Возвращает «послать сейчас». */
function useHeartbeat(
  sessionId: string,
  enabled: boolean,
  inputAgeMs: () => number,
) {
  const send = useAtomSet(heartbeatAtom, { mode: "promiseExit" });
  const [gone, setGone] = useState(false);
  const active = enabled && !gone;

  const beat = useCallback(async () => {
    const age = Math.min(inputAgeMs(), maxInputAgeMs);
    const exit = await send({ payload: { sessionId, inputAgeMs: age } });
    if (Exit.isFailure(exit) && errorTag(exit.cause) === "SessionNotFound") {
      setGone(true);
    }
  }, [send, sessionId, inputAgeMs]);

  useEffect(() => {
    if (!active) return;
    void beat();
    // Скрытая вкладка тоже шлёт: браузер может реже будить таймер — это нормально.
    const timer = setInterval(() => void beat(), HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [active, beat]);

  return useCallback(() => {
    if (active) void beat();
  }, [active, beat]);
}

function SessionPage() {
  const { id } = sessionRoute.useParams();
  const navigate = useNavigate();
  const watchAtom = sessionWatchAtom(id);
  const watch = useAtomValue(watchAtom);
  const resubscribe = useAtomRefresh(watchAtom);
  const stop = useAtomSet(stopSessionAtom, { mode: "promiseExit" });
  const start = useAtomSet(startSessionAtom, { mode: "promiseExit" });
  const streamSettings = useStreamSettings();
  const share = useShare(id);
  const windows = useSessionWindows(id);
  const reportStream = useStreamReport(id);
  const plan = useAtomValue(accountPlanAtom);
  const me = useAtomValue(meAtom);
  const [openedAt] = useState(() => new Date());
  const month = useAtomValue(timeSummaryAtom(currentMonth(openedAt)));
  const { monetization } = useBrand();
  const qualityLimits = AsyncResult.isSuccess(plan)
    ? {
        maxResolution: plan.value.tariff.maxResolution,
        maxBitrateMbps: plan.value.tariff.maxBitrateMbps,
      }
    : undefined;
  const higherTariffExists =
    AsyncResult.isSuccess(plan) &&
    showHigherTariffHint(monetization, plan.value);

  const view = Option.getOrUndefined(AsyncResult.value(watch));
  const { onGamepad } = usePlayReport(id, view?.state === "playing");
  const input = useInputActivity({ onGamepad });
  const found = useSiteEvent({ quiet: true });
  const tag = resultErrorTag(watch);
  const notFound = tag === "SessionNotFound";
  const unauthorized = isUnauthorized(watch);
  const terminal = view !== undefined && isTerminalSessionState(view.state);
  // Поток жив (или завершился после терминального состояния) — связь в порядке.
  const connected = AsyncResult.isSuccess(watch);
  const [stalled, restartWait] = useStalled(
    !connected && !notFound && !unauthorized,
  );

  // Обрыв сокета: поток падает с RpcClientError — подписываемся заново
  // (первый элемент нового потока — текущее состояние).
  const failedTransiently =
    AsyncResult.isFailure(watch) &&
    !watch.waiting &&
    !notFound &&
    !unauthorized;
  useEffect(() => {
    if (!failedTransiently) return;
    const timer = setTimeout(resubscribe, RESUBSCRIBE_MS);
    return () => clearTimeout(timer);
  }, [failedTransiently, resubscribe]);

  // десктоп-приложение: в игре крестик прячет окно в трей
  useDesktopGameStatus(view);

  const beatNow = useHeartbeat(
    id,
    view !== undefined && !terminal && !notFound,
    input.ageMs,
  );

  const toLibrary = useCallback(
    () => void navigate({ to: "/app" }),
    [navigate],
  );

  const onHere = useCallback(() => {
    input.touch();
    beatNow();
  }, [input, beatNow]);

  const onExit = useCallback(
    () => exitSession(id, { stop, navigate: (to) => void navigate(to) }),
    [stop, id, navigate],
  );

  const onPlayAgain = useCallback(async () => {
    if (view === undefined) return;
    await playAgain(view.appId, {
      start,
      navigate: (to) => void navigate(to),
    });
  }, [start, view, navigate]);

  const retry = () => {
    restartWait();
    resubscribe();
  };

  const guard = authGuard(watch, { home: homePath() });
  if (guard) return guard;
  if (notFound) return <SessionMissing onLibrary={toLibrary} />;
  if (view === undefined) {
    return stalled ? (
      <main className="flex min-h-dvh items-center justify-center px-6">
        <ServerUnreachable onRetry={retry} />
      </main>
    ) : (
      <FullscreenLoader />
    );
  }

  return (
    <>
      <Player
        view={view}
        onExit={onExit}
        onHere={onHere}
        onLibrary={toLibrary}
        onFrameLoad={input.attachFrame}
        onPlayAgain={() => void onPlayAgain()}
        streamSettings={streamSettings}
        higherTariffExists={higherTariffExists}
        share={share}
        windows={windows}
        reportStream={reportStream}
        toast={<AchievementToast />}
        onTutorialDone={() => void found("tour")}
        {...(AsyncResult.isSuccess(me) ? { owner: me.value } : {})}
        {...(AsyncResult.isSuccess(month)
          ? {
              earlierTodaySeconds: earlierTodaySeconds(
                month.value.sessions,
                { appId: view.appId, sessionId: id },
                openedAt,
              ),
            }
          : {})}
        {...(qualityLimits !== undefined ? { qualityLimits } : {})}
      />
      {stalled && (
        // Стрим идёт отдельным соединением и может работать дальше — не закрываем его.
        <div className="fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
          <div className="flex items-center gap-3 rounded-md border bg-background/95 px-4 py-2 text-sm shadow-lg">
            Не удалось связаться с сервером
            <Button size="sm" variant="outline" onClick={retry}>
              Повторить
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

export const sessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/session/$id",
  component: SessionPage,
});
