// Высота — экран минус отступы сетки (`h-[calc(100dvh-3rem)]`): логотип всегда у верха,
// аватар у низа, при прокрутке не уезжает.
import { Link } from "@tanstack/react-router";
import {
  BarChart3,
  Bug,
  Clock,
  LayoutGrid,
  Search,
  Trophy,
} from "lucide-react";
import type { ComponentType } from "react";
import type { CurrentUserShape } from "@cg/rpc";
import { NewDot, sectionLabel } from "@/shared/shell/NewDot";
import { UserAvatar } from "@/shared/shell/UserAvatar";
import { useBrand } from "@/brands";
import { BrandLogo } from "@/shared/brand/BrandLogo";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

type SectionLink = {
  readonly to: "/app" | "/app/trending" | "/app/time" | "/app/achievements";
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
};

const SECTIONS: ReadonlyArray<SectionLink> = [
  { to: "/app", label: "Мои игры", icon: LayoutGrid },
  { to: "/app/trending", label: "В тренде", icon: BarChart3 },
  { to: "/app/time", label: "Время", icon: Clock },
  { to: "/app/achievements", label: "Ачивки", icon: Trophy },
];

// Имя ссылки для скринридера берётся из `aria-label` на `Link`, поэтому иконке
// достаточно быть декоративной.
function RailIcon({
  icon: Icon,
  children,
}: {
  icon: ComponentType<{ className?: string }>;
  children?: React.ReactNode;
}) {
  return (
    <>
      <Icon aria-hidden className="size-5" />
      {children}
    </>
  );
}

const linkClassName =
  "relative flex size-11 items-center justify-center rounded-2xl text-[#8a90a8] transition-colors hover:bg-white/5 hover:text-[#eef1ff]";

export function Rail({
  user,
  onReportBug,
  onLogoClick,
  newAchievements = false,
}: {
  user: CurrentUserShape;
  onReportBug?: (() => void) | undefined;
  onLogoClick?: (() => void) | undefined;
  /** Есть нераспечатанные ачивки — точка у раздела. */
  newAchievements?: boolean | undefined;
}) {
  const brand = useBrand();
  return (
    <nav
      aria-label="Разделы"
      className="flex h-[calc(100dvh-3rem)] w-[84px] flex-col items-center gap-2 rounded-[40px] bg-[#13161d] py-5"
    >
      <Link
        to="/app"
        aria-label={brand.name}
        onClick={onLogoClick}
        className="mb-6"
      >
        {brand.LiveMark ? (
          <brand.LiveMark height={36} title={brand.name} />
        ) : (
          <BrandLogo iconOnly progress={1} height={36} />
        )}
      </Link>
      {SECTIONS.map(({ to, label, icon }) => (
        <Tooltip key={to}>
          <TooltipTrigger asChild>
            <Link
              to={to}
              aria-label={sectionLabel(to, label, newAchievements)}
              activeOptions={{ exact: true, includeSearch: false }}
              activeProps={{
                "aria-current": "page",
                className: "bg-[#262a36] text-[#eef1ff]",
              }}
              className={linkClassName}
            >
              <RailIcon icon={icon}>
                {newAchievements && to === "/app/achievements" && (
                  <NewDot className="top-2 right-2 border-[#13161d]" />
                )}
              </RailIcon>
            </Link>
          </TooltipTrigger>
          <TooltipContent side="right">{label}</TooltipContent>
        </Tooltip>
      ))}
      <div className="flex-1" />
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to="/app"
            search={{ focus: "q" }}
            aria-label="Поиск"
            className={linkClassName}
          >
            <RailIcon icon={Search} />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">Поиск</TooltipContent>
      </Tooltip>
      {onReportBug && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Сообщить о проблеме"
              onClick={onReportBug}
              className={linkClassName}
            >
              <RailIcon icon={Bug} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">Сообщить о проблеме</TooltipContent>
        </Tooltip>
      )}
      <Link
        to="/app/profile"
        aria-label="Профиль"
        activeOptions={{ includeSearch: false }}
        activeProps={{
          "aria-current": "page",
          className: "ring-2 ring-[#eef1ff]",
        }}
        className="mt-1 rounded-full"
      >
        <UserAvatar user={user} className="size-10" />
      </Link>
    </nav>
  );
}
