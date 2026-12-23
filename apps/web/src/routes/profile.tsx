// Старый адрес профиля: на него ведут закладки и `errorCallbackURL` из начатых привязок,
// поэтому редирект сохраняет `?error=`.
import { createRoute, redirect } from "@tanstack/react-router";
import { rootRoute } from "./__root";

export const profileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/profile",
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === "string" ? { error: search.error } : {},
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/app/profile", search, replace: true });
  },
});
