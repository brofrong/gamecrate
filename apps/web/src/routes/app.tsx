import { useAtomValue } from "@effect/atom-react";
import {
  createRoute,
  Navigate,
  Outlet,
  redirect,
  useMatches,
} from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useState } from "react";
import { AppShell } from "@/shared/shell/AppShell";
import {
  AchievementsPage,
  useKnock,
  useNewAchievements,
  useSiteEvent,
} from "@/features/achievements";
import {
  CratePage,
  GamePage,
  GameStage,
  MyGamesPage,
  TrendingPage,
  parseSearch,
  toSearch,
} from "@/features/library";
import { PlansRouteView } from "@/features/plans";
import {
  AccountSection,
  DataSection,
  DevicesSection,
  GameSection,
  PlanSection,
  ProfileLayout,
} from "@/features/profile";
import { TimePage } from "@/features/time";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { useStalled } from "@/shared/lib/useStalled";
import { authGuard } from "@/features/auth";
import { BugReportDialog } from "@/features/feedback";
import { meAtom } from "@/features/auth/rpc";
import { rootRoute } from "./__root";

function AppLayout() {
  const me = useAtomValue(meAtom);
  const [stalled, restartWait] = useStalled(AsyncResult.isInitial(me));
  // Не `useLocation`: адрес меняется раньше страницы, и сцена сжалась бы ещё над старой.
  const page = useMatches({
    select: (matches) => matches.at(-1)?.pathname ?? "/app",
  });
  const [bugOpen, setBugOpen] = useState(false);
  const newAchievements = useNewAchievements();
  const found = useSiteEvent();
  const onLogoClick = useKnock(useCallback(() => void found("knock"), [found]));

  const guard = authGuard(me, { login: window.location.pathname });
  if (guard) return guard;

  if (AsyncResult.isFailure(me) || stalled) {
    return <ServerUnreachable onRetry={restartWait} />;
  }

  if (!AsyncResult.isSuccess(me)) return null;

  return (
    <AppShell
      user={me.value}
      stage={<GameStage page={page} />}
      onReportBug={() => setBugOpen(true)}
      onLogoClick={onLogoClick}
      newAchievements={newAchievements}
    >
      <Outlet />
      <BugReportDialog open={bugOpen} onOpenChange={setBugOpen} />
    </AppShell>
  );
}

export const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/app",
  component: AppLayout,
});

/**
 * `focus` — фокус на поиске (ссылка «Поиск» в полоске разделов); `error` — ошибка привязки
 * Steam из `errorCallbackURL` у `linkSteam("/app")` (сюда же редиректит старый `/library`).
 * Фильтры — строки, как в URL, а не `Filters`. TanStack Router синхронизирует адрес с
 * результатом `validateSearch`, поэтому поля, равные умолчанию, не пишем (`toSearch`):
 * иначе `/app` превращался бы в `/app?status=all&sort=recent&...`.
 */
type AppIndexSearch = Partial<
  Record<
    "status" | "sort" | "proton" | "chips" | "q" | "store" | "collection",
    string
  >
> & {
  focus?: "q";
  error?: string;
};

export const appIndexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  // Чип «Играть бесплатно» был фильтром `?status=free`; свои игры переехали на
  // «Из ящика», старые ссылки ведут туда. `validateSearch` такой статус уже отбросил —
  // смотрим в сырую строку адреса.
  beforeLoad: ({ location }) => {
    if (new URLSearchParams(location.searchStr).get("status") === "free") {
      throw redirect({ to: "/app/crate", replace: true });
    }
  },
  validateSearch: (search: Record<string, unknown>): AppIndexSearch => ({
    ...toSearch(parseSearch(search)),
    ...(search.focus === "q" ? { focus: "q" as const } : {}),
    ...(typeof search.error === "string" ? { error: search.error } : {}),
  }),
  component: MyGamesPage,
});

export const appTrendingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/trending",
  component: TrendingPage,
});

export const appCrateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/crate",
  component: CratePage,
});

export const appTimeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/time",
  validateSearch: (search: Record<string, unknown>): { month?: string } =>
    typeof search.month === "string" ? { month: search.month } : {},
  component: TimePage,
});

export const appAchievementsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/achievements",
  component: AchievementsPage,
});

/** Заглушка; у партнёрской витрины — подписка у партнёра (`PlansRouteView` выбирает по витрине). */
export const appPlansRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/plans",
  component: PlansRouteView,
});

function ProfileRouteView() {
  const { error } = appProfileRoute.useSearch();
  return (
    <ProfileLayout error={error}>
      <Outlet />
    </ProfileLayout>
  );
}

/** `error` — ошибка привязки входа из `errorCallbackURL` у `linkProvider`. */
export const appProfileRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/profile",
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === "string" ? { error: search.error } : {},
  component: ProfileRouteView,
});

export const appProfileAccountRoute = createRoute({
  getParentRoute: () => appProfileRoute,
  path: "/",
  component: AccountSection,
});

export const appProfilePlanRoute = createRoute({
  getParentRoute: () => appProfileRoute,
  path: "/plan",
  component: PlanSection,
});

export const appProfileGameRoute = createRoute({
  getParentRoute: () => appProfileRoute,
  path: "/game",
  component: GameSection,
});

export const appProfileDevicesRoute = createRoute({
  getParentRoute: () => appProfileRoute,
  path: "/devices",
  component: DevicesSection,
});

export const appProfileDataRoute = createRoute({
  getParentRoute: () => appProfileRoute,
  path: "/data",
  component: DataSection,
});

/** Нечисловой или не положительный `appId` — редирект на `/app`. */
function GameRoutePage() {
  const { appId } = appGameRoute.useParams();
  if (!Number.isInteger(appId) || appId <= 0) return <Navigate to="/app" />;
  return <GamePage key={appId} appId={appId} />;
}

export const appGameRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/game/$appId",
  params: {
    parse: ({ appId }) => ({ appId: Number(appId) }),
    stringify: ({ appId }) => ({ appId: String(appId) }),
  },
  component: GameRoutePage,
});
