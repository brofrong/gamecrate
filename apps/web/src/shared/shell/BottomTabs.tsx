import type { CurrentUserShape } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { BarChart3, Bug, Clock, LayoutGrid, Package } from "lucide-react";
import { Fragment, type ComponentType } from "react";
import { UserAvatar } from "@/shared/shell/UserAvatar";

type Tab = {
  readonly to:
    "/app" | "/app/trending" | "/app/crate" | "/app/time" | "/profile";
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }> | null;
};

const TABS: ReadonlyArray<Tab> = [
  { to: "/app", label: "Мои игры", icon: LayoutGrid },
  { to: "/app/trending", label: "В тренде", icon: BarChart3 },
  { to: "/app/crate", label: "Из ящика", icon: Package },
  { to: "/app/time", label: "Время", icon: Clock },
  { to: "/profile", label: "Профиль", icon: null },
];

const tabClassName =
  "flex flex-1 flex-col items-center gap-1 text-[10px] font-medium text-[#8a90a8]";

export function BottomTabs({
  user,
  onReportBug,
}: {
  user: CurrentUserShape;
  onReportBug?: (() => void) | undefined;
}) {
  return (
    <nav
      aria-label="Разделы"
      className="flex h-[84px] items-start justify-between border-t border-white/10 bg-[#0d0f14]/95 px-1 pt-2"
    >
      {TABS.map(({ to, label, icon: Icon }) => (
        <Fragment key={to}>
          {Icon === null && onReportBug && (
            <button
              type="button"
              aria-label="Сообщить о проблеме"
              onClick={onReportBug}
              className={tabClassName}
            >
              <Bug className="size-6" />
              Проблема
            </button>
          )}
          <Link
            to={to}
            activeOptions={{ exact: true, includeSearch: false }}
            activeProps={{
              "aria-current": "page",
              className: "text-[#eef1ff]",
            }}
            className={tabClassName}
          >
            {Icon === null ? (
              <UserAvatar user={user} className="size-6 text-[11px]" />
            ) : (
              <Icon className="size-6" />
            )}
            {label}
          </Link>
        </Fragment>
      ))}
    </nav>
  );
}
