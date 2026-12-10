// Новая игра, пока прошлая сессия ещё завершается (у обеих один профиль Steam). Пока прошлая
// жива, `session.start` не зовём: сервер вернул бы её же.
import { type CloudStatus, isFinishing, type SessionView } from "@cg/rpc";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { createRoute, useNavigate } from "@tanstack/react-router";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import { LoadingScreen, reportStartError } from "@/features/session";
import { authGuard } from "@/features/auth";
import { gameAtom } from "@/features/library/rpc";
import {
  activeSessionAtom,
  startSessionArgs,
  startSessionAtom,
} from "@/features/session/rpc";
import { errorTag } from "@/shared/rpc";
import { rootRoute } from "./__root";

/** Для `LoadingScreen`, пока настоящей сессии нет; поля, кроме `installExpected`, нейтральные. */
export function pendingLaunchView(game: {
  appId: number;
  name: string;
  cloud: CloudStatus;
}): SessionView {
  return {
    id: "",
    appId: game.appId,
    gameName: game.name,
    state: "queued",
    streamReady: false,
    failReason: null,
    idleDeadline: null,
    installPercent: null,
    stage: null,
    installStage: null,
    hadInstall: false,
    timing: null,
    playedSeconds: 0,
    previousPlayedAt: null,
    createdAt: new Date(0).toISOString(),
    queue: null,
    limit: null,
    stopRequested: false,
    installExpected: game.cloud._tag !== "Ready",
    streamToken: null,
    steamDialog: null,
  };
}

function LaunchPage() {
  const { appId } = launchRoute.useParams();
  const navigate = useNavigate();
  const active = useAtomValue(activeSessionAtom);
  const game = useAtomValue(gameAtom(appId));
  const start = useAtomSet(startSessionAtom, { mode: "promiseExit" });
  const [openedAt] = useState(() => Date.now());

  // Поток повторяет состояние, StrictMode запускает эффекты дважды, а TanStack переиспользует
  // компонент при смене params — поэтому храним appId, а не флаг: один `session.start` на визит.
  // `left`: после «Отменить» или ухода со страницы — ни запуска, ни перехода.
  const startedAppId = useRef<number | null>(null);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const previous = AsyncResult.isSuccess(active) ? active.value : undefined;
  const waitingPrevious = previous != null && isFinishing(previous);
  const canStart = previous !== undefined && !waitingPrevious;

  useEffect(() => {
    if (!canStart || startedAppId.current === appId || left.current) return;
    startedAppId.current = appId;
    void start(startSessionArgs(appId)).then((exit) => {
      if (left.current) return;
      if (Exit.isSuccess(exit)) {
        void navigate({
          to: "/session/$id",
          params: { id: exit.value.id },
          replace: true,
        });
        return;
      }
      const tag = errorTag(exit.cause);
      reportStartError(tag);
      // Гостя `reportStartError` уже уводит на вход.
      if (tag !== "Unauthorized") void navigate({ to: "/app", replace: true });
    });
  }, [canStart, start, appId, navigate]);

  const guard = authGuard(active, { home: "/" });
  if (guard) return guard;

  const view = pendingLaunchView(
    AsyncResult.isSuccess(game)
      ? game.value
      : { appId, name: "", cloud: { _tag: "Ready" } },
  );
  const now = Date.now();
  return (
    <main className="fixed inset-0 bg-black">
      <LoadingScreen
        view={view}
        msInStage={now - openedAt}
        nowServerMs={now}
        onCancel={() => {
          left.current = true;
          void navigate({ to: "/app", replace: true });
        }}
        onReveal={undefined}
        waitingPrevious={waitingPrevious}
      />
    </main>
  );
}

export const launchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/launch/$appId",
  params: {
    parse: ({ appId }) => ({ appId: Number(appId) }),
    stringify: ({ appId }) => ({ appId: String(appId) }),
  },
  component: LaunchPage,
});
