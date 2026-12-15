import { createRootRoute, Link, Outlet } from "@tanstack/react-router";
import { FeedbackBanner } from "@/features/feedback";
import { QueueWatcher } from "@/features/session";
import { Button } from "@/shared/ui/button";
import { Toaster } from "@/shared/ui/sonner";
import { homePath } from "@/shared/lib/desktop";

function RootLayout() {
  return (
    <>
      {/* Heartbeat очереди и «сервер готов» — с любой страницы, не только `/session/$id`.
          Гостю и без активной сессии ничего не делает. */}
      <QueueWatcher />
      <FeedbackBanner />
      <Outlet />
      <Toaster position="bottom-right" richColors />
    </>
  );
}

function NotFound() {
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
