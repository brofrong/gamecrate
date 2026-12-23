import { useAtomValue } from "@effect/atom-react";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { Bug, LogOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type * as React from "react";
import { toast } from "sonner";
import { authErrorMessage, signOut } from "@/features/auth";
import { meAtom } from "@/features/auth/rpc";
import { BUG_REPORT_LABEL, BugReportDialog } from "@/features/feedback";
import { Button } from "@/shared/ui/button";

const PROFILE = "/app/profile";

const SECTIONS = [
  { to: PROFILE, label: "Аккаунт" },
  { to: "/app/profile/plan", label: "Подписка" },
  { to: "/app/profile/game", label: "Игра и экран" },
  { to: "/app/profile/devices", label: "Устройства" },
  { to: "/app/profile/data", label: "Мои данные" },
] as const;

/**
 * Адрес, с которого пришли в профиль. Роутер обновляет `resolvedLocation` эффектом после
 * отрисовки страницы, поэтому при первом рендере там ещё прошлый адрес.
 */
function useCameFrom() {
  const router = useRouter();
  const [cameFrom] = useState(() => {
    const previous = router.stores.resolvedLocation.get();
    return previous === undefined || previous.pathname.startsWith(PROFILE)
      ? undefined
      : `${previous.pathname}${previous.searchStr}`;
  });
  return cameFrom;
}

export function ProfileLayout({
  error,
  children,
}: {
  /** Код ошибки привязки из `errorCallbackURL` Better Auth. */
  error?: string | undefined;
  children: React.ReactNode;
}) {
  const me = useAtomValue(meAtom);
  const { pathname } = useLocation();
  const cameFrom = useCameFrom();
  const [bugOpen, setBugOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const isAdmin = AsyncResult.isSuccess(me) && me.value.role === "admin";

  useEffect(() => {
    if (error !== undefined) toast.error(authErrorMessage(error));
  }, [error]);

  // На телефоне открытый раздел может быть за краем строки.
  useEffect(() => {
    navRef.current
      ?.querySelector("[aria-current=page]")
      ?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [pathname]);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-2">
        <h1 className="mr-auto text-2xl font-bold">Профиль</h1>
        {isAdmin && (
          <Button asChild variant="ghost" size="sm">
            <Link to="/admin">Админка</Link>
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => void signOut()}>
          <LogOut />
          Выйти
        </Button>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[180px_minmax(0,720px)]">
        <nav
          ref={navRef}
          aria-label="Разделы профиля"
          className="-mx-4 flex [scrollbar-width:none] gap-1 overflow-x-auto px-4 md:mx-0 md:px-0 lg:sticky lg:top-6 lg:flex-col"
        >
          {SECTIONS.map(({ to, label }) => (
            <Link
              key={to}
              to={to}
              activeOptions={{ exact: true, includeSearch: false }}
              activeProps={{
                "aria-current": "page",
                className: "bg-[#262a36] text-[#eef1ff]",
              }}
              className="rounded-xl px-3 py-2 text-sm font-medium whitespace-nowrap text-[#9aa0b8] transition-colors outline-none hover:bg-white/5 hover:text-[#eef1ff] focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
            >
              {label}
            </Link>
          ))}
        </nav>
        <div className="flex flex-col gap-3.5">
          {children}
          {/* На широком экране жучок есть в боковом меню. */}
          <Button
            variant="secondary"
            onClick={() => setBugOpen(true)}
            className="h-11 w-full md:hidden"
          >
            <Bug />
            {BUG_REPORT_LABEL}
          </Button>
        </div>
      </div>
      <BugReportDialog
        open={bugOpen}
        onOpenChange={setBugOpen}
        cameFrom={cameFrom}
      />
    </div>
  );
}
