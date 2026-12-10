// Остальные ошибки и пустые состояния каждая страница разбирает сама.
import { Navigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import type { ReactElement } from "react";
import { resultErrorTag } from "@/shared/rpc";

export const isUnauthorized = <A, E extends { readonly _tag: string }>(
  result: AsyncResult.AsyncResult<A, E>,
): boolean => resultErrorTag(result) === "Unauthorized";

export type AuthGuardTarget =
  /** На `/login`, после входа вернуть на `next`. */
  | { readonly login: string }
  /** Просто на главную (`/` или `/app` в десктопе) — страница без входа не имеет смысла. */
  | { readonly home: "/" | "/app" }
  /** Остаться на месте и показать это (админка входит через свой Pocket ID). */
  | { readonly show: ReactElement };

/** `null` — страницу можно рисовать дальше. */
export function authGuard<A, E extends { readonly _tag: string }>(
  result: AsyncResult.AsyncResult<A, E>,
  target: AuthGuardTarget,
  loading?: ReactElement,
): ReactElement | null {
  if (loading !== undefined && AsyncResult.isInitial(result)) return loading;
  if (!isUnauthorized(result)) return null;
  if ("login" in target) {
    return <Navigate to="/login" search={{ next: target.login }} />;
  }
  if ("home" in target) return <Navigate to={target.home} />;
  return target.show;
}
