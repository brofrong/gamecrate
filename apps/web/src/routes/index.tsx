// Решение владельца: вошедшего не уводим в `/app`, кнопки лендинга сами ведут в библиотеку.
// Лендинг статичен, поэтому показываем его сразу, не дожидаясь `auth.me`: пока ответа нет
// или сервер недоступен, кнопки ведут на `/login`.
import { useAtomValue } from "@effect/atom-react";
import { createRoute, Navigate } from "@tanstack/react-router";
import type { CurrentUserShape } from "@cg/rpc";
import { AsyncResult } from "effect/reactivity";
import { BrandSlot } from "@/shared/brand/BrandSlot";
import { LandingPage } from "@/features/landing";
import { isDesktop } from "@/shared/lib/desktop";
import { meAtom } from "@/features/auth/rpc";
import { rootRoute } from "./__root";

/** Только успешный ответ `auth.me`, всё остальное — нет. */
export const landingSignedIn = (
  me: AsyncResult.AsyncResult<CurrentUserShape, { readonly _tag: string }>,
): boolean => AsyncResult.isSuccess(me);

function BrowserLanding() {
  const me = useAtomValue(meAtom);
  return (
    <BrandSlot
      name="landing"
      fallback={LandingPage}
      signedIn={landingSignedIn(me)}
    />
  );
}

/** В десктоп-приложении лендинга нет — сразу библиотека. */
export function IndexPage() {
  return isDesktop() ? <Navigate to="/app" replace /> : <BrowserLanding />;
}

export const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: IndexPage,
});
