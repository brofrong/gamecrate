// Кнопка в шапке раздела, под которой открывается карточка.
import type * as React from "react";
import { cn } from "@/shared/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

export const headerPillClassName =
  "flex h-[38px] shrink-0 items-center gap-2 rounded-full bg-[#171a23] px-3.5 text-sm font-medium whitespace-nowrap text-[#cfd3e6] transition-colors hover:bg-[#262b3a] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-accent aria-expanded:bg-[#262b3a] aria-expanded:text-white";

/** Нужно внимание игрока: видно, не открывая карточку. */
export const headerPillWarnClassName =
  "text-[#ffd166] ring-1 ring-[#ffd166] ring-inset hover:text-[#ffd166]";

export function HeaderPill({
  title,
  label,
  warn = false,
  children,
}: {
  /** Имя карточки для читалок. */
  title: string;
  label: React.ReactNode;
  warn?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(headerPillClassName, warn && headerPillWarnClassName)}
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={title}
        align="end"
        sideOffset={10}
        collisionPadding={16}
        hideWhenDetached
        className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-4 rounded-[22px] border-white/10 bg-[#1b1f2b] p-[18px] text-[#eef1ff] shadow-[0_24px_60px_rgba(0,0,0,.8)] [&_[data-slot=button]]:bg-white/10 [&_[data-slot=button]]:hover:bg-white/17"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
