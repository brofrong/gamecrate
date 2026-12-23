import type { CurrentUserShape } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { BarChart3, Bug, Clock, LayoutGrid, Trophy } from "lucide-react";
import { Fragment, type ComponentType } from "react";
import { NewDot, sectionLabel } from "@/shared/shell/NewDot";
import { UserAvatar } from "@/shared/shell/UserAvatar";

type Tab = {
  readonly to:
    | "/app"
    | "/app/trending"
    | "/app/time"
    | "/app/achievements"
    | "/app/profile";
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }> | null;
};

const TABS: ReadonlyArray<Tab> = [
  { to: "/app", label: "Мои игры", icon: LayoutGrid },
  { to: "/app/trending", label: "В тренде", icon: BarChart3 },
  { to: "/app/time", label: "Время", icon: Clock },
  { to: "/app/achievements", label: "Ачивки", icon: Trophy },
  { to: "/app/profile", label: "Профиль", icon: null },
];

const tabClassName =
  "flex flex-1 flex-col items-center gap-1 text-[10px] font-medium text-[#8a90a8]";

export function BottomTabs({
  user,
  onReportBug,
  newAchievements = false,
}: {
  user: CurrentUserShape;
  onReportBug?: (() => void) | undefined;
  /** Есть нераспечатанные ачивки — точка у раздела. */
  newAchievements?: boolean | undefined;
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
            aria-label={sectionLabel(to, label, newAchievements)}
            activeOptions={{
              // У профиля есть вложенные разделы, а `/app` — начало всех адресов.
              exact: to !== "/app/profile",
              includeSearch: false,
            }}
            activeProps={{
              "aria-current": "page",
              className: "text-[#eef1ff]",
            }}
            className={tabClassName}
          >
            {Icon === null ? (
              <UserAvatar user={user} className="size-6 text-[11px]" />
            ) : (
              <span className="relative">
                <Icon className="size-6" />
                {newAchievements && to === "/app/achievements" && (
                  <NewDot className="-top-0.5 -right-1 border-[#0d0f14]" />
                )}
              </span>
            )}
            {label}
          </Link>
        </Fragment>
      ))}
    </nav>
  );
}
