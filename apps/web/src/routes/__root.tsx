import {
  createRootRoute,
  Link,
  Outlet,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { KonamiCode, useSiteEvent } from "@/features/achievements";
import { AppUpdatePopup } from "@/features/download";
import { FeedbackPopup, feedbackPopupHiddenOn } from "@/features/feedback";
import { QueueWatcher, WithoutSession } from "@/features/session";
import { Button } from "@/shared/ui/button";
import { Toaster } from "@/shared/ui/sonner";
import { homePath } from "@/shared/lib/desktop";

function RootLayout() {
  return (
    <>
      {/* Heartbeat очереди и «сервер готов» — с любой страницы, не только `/session/$id`.
          Гостю и без активной сессии ничего не делает. */}
      <QueueWatcher />
      <FeedbackPopup />
      <AppUpdate />
      <KonamiCode />
      <Outlet />
      <Toaster position="bottom-right" richColors />
    </>
  );
}

function AppUpdate() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  if (feedbackPopupHiddenOn(pathname)) return null;
  return (
    <WithoutSession>
      <AppUpdatePopup />
    </WithoutSession>
  );
}

function NotFound() {
  const found = useSiteEvent();
  useEffect(() => void found("lost"), [found]);
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4">
      <p className="text-lg">Страница не найдена</p>
      <Button asChild variant="outline">
        <Link to={homePath()}>На главную</Link>
      </Button>
    </main>
  );
}

export const rootRoute = createRootRoute({
  component: RootLayout,
  notFoundComponent: NotFound,
});
