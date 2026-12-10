// `/session/$id`: экран игры. Состояние — поток `session.watch`; пока страница открыта и
// сессия активна — heartbeat каждые 5 с с `inputAgeMs` (мс с последнего ввода).
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { isTerminalSessionState, maxInputAgeMs } from "@cg/rpc";
import { createRoute, useNavigate } from "@tanstack/react-router";
import { Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useBrand } from "@/brands";
import { FullscreenLoader } from "@/shared/ui/FullscreenLoader";
import { Player } from "@/components/Player";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { SessionMissing } from "@/components/SessionStatus";
import { useShare } from "@/components/session/useShare";
import { Button } from "@/shared/ui/button";
import { homePath } from "@/shared/lib/desktop";
import { useDesktopGameStatus } from "@/lib/desktopStatus";
import { useInputActivity } from "@/lib/inputActivity";
import { showHigherTariffHint } from "@/lib/planFormat";
import { reportStartError } from "@/lib/usePlaySession";
import { useStalled } from "@/shared/lib/useStalled";
import { useStreamSettings } from "@/lib/useStreamSettings";
import { authGuard, isUnauthorized } from "@/features/auth";
import { accountPlanAtom } from "@/features/plans/rpc";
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
 * `onPlayAgain` для `SessionStatus`/`Player`: запускает ту же игру заново (§3.2,
 * «Готово» на экране QR после пропавшего входа) и переходит на новую сессию.
 * Выделено в чистую функцию — зависимости (`start`/`navigate`) подаются явно,
 * так тест может подставить фейковый RPC-клиент и фейковую навигацию без рендера
 * всего маршрута (его атомы `features/session/rpc` открывают настоящий сокет).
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
 * `onExit` для `Player`/«Отменить» на экране загрузки: сразу переводит игрока в
 * библиотеку, не дожидаясь ответа `session.stop` (§5 — мгновенный выход). Карточка
 * активной сессии (живой поток `activeSessionAtom`, задача 4) сама покажет
 * «завершается…», когда сервер получит запрос на остановку — обновлять вручную
 * не нужно. `SessionNotFound` — сессия уже закончилась, тоже не ошибка.
 * Выделена в чистую функцию по тому же принципу, что и `playAgain`: тест
 * подаёт фейковые `stop`/`navigate` без рендера всего маршрута.
 */
export const exitSession = (
  sessionId: string,
  deps: {
    readonly stop: (args: {
      payload: { sessionId: string };
    }) => Promise<Exit.Exit<void, { readonly _tag: string }>>;
    readonly navigate: (to: { readonly to: "/app" }) => void;
  },
): void => {
  deps.navigate({ to: "/app" });
  void deps.stop({ payload: { sessionId } }).then((exit) => {
    if (Exit.isSuccess(exit)) return;
    const stopTag = errorTag(exit.cause);
    if (stopTag === "SessionNotFound") return;
    if (stopTag === "Unauthorized") {
      window.location.assign("/");
      return;
    }
    toast.error("Не удалось завершить игру. Попробуйте ещё раз.");
  });
};

/** Пауза перед переподпиской на `session.watch` после обрыва сокета. */
const RESUBSCRIBE_MS = 2_000;

/**
 * Heartbeat каждые `HEARTBEAT_MS`, пока `enabled`, и сразу при включении.
 * `SessionNotFound` — сессия закончилась или чужая: больше не шлём.
 * Возвращает «послать сейчас».
 */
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
  const input = useInputActivity();
  const streamSettings = useStreamSettings();
  const share = useShare(id);
  const plan = useAtomValue(accountPlanAtom);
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
