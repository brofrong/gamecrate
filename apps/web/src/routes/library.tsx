// Старый адрес библиотеки. Better Auth возвращает ошибку привязки Steam как `/library?error=...`
// (errorCallbackURL из старых ссылок и писем), поэтому редирект на `/app` сохраняет `?error=`.
import { createRoute, Navigate } from "@tanstack/react-router";
import { rootRoute } from "./__root";

function LibraryRedirect() {
  const { error } = libraryRoute.useSearch();
  return (
    <Navigate to="/app" search={error === undefined ? {} : { error }} replace />
  );
}

export const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === "string" ? { error: search.error } : {},
  component: LibraryRedirect,
});
