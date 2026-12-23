// Прототип — `docs/brand/prototypes/app-home.html`.
import type * as React from "react";
import { cn } from "@/shared/lib/utils";

export function Panel({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "flex flex-col gap-3 rounded-[20px] bg-[#13161d] p-[18px]",
        className,
      )}
    >
      {children}
    </section>
  );
}

export function PanelHeader({
  icon,
  title,
  pill,
  className,
}: {
  icon: React.ReactNode;
  title: string;
  pill?: React.ReactNode;
  className?: string;
}) {
  return (
    <h2
      className={cn(
        "flex items-center gap-2.5 text-[17px] font-bold text-[#eef1ff]",
        className,
      )}
    >
      <span
        aria-hidden
        className="flex size-[30px] items-center justify-center rounded-full bg-[#2a2e3a] font-mono text-[10px] font-bold"
      >
        {icon}
      </span>
      {title}
      {pill !== undefined && (
        <span className="ml-auto flex items-center">{pill}</span>
      )}
    </h2>
  );
}

/** Заголовок панели без значка: бейдж рядом, пояснение под ним. */
export function PanelTitle({
  title,
  tag,
  hint,
}: {
  title: string;
  tag?: React.ReactNode;
  hint?: string;
}) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-bold text-[#eef1ff]">{title}</h2>
        {tag}
      </div>
      {hint !== undefined && (
        <p className="mt-0.5 text-[13px] text-[#8a90a8]">{hint}</p>
      )}
    </div>
  );
}

export function PanelTag({
  children,
  tone = "ok",
}: {
  children: React.ReactNode;
  tone?: "ok" | "warn" | "muted";
}) {
  return (
    <span
      className={cn(
        "rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap",
        tone === "ok" && "bg-[#12382a] text-[#5fe3a9]",
        tone === "warn" && "bg-[#3d2f12] text-[#ffc861]",
        tone === "muted" && "bg-[#2a2e3a] text-[#b9bed2]",
      )}
    >
      {children}
    </span>
  );
}

export function PanelRows({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col divide-y divide-white/[0.06]">{children}</div>
  );
}

/** Подпись слева, действия справа; на узком экране действия переносятся под подпись. */
export function PanelRow({
  title,
  titleFor,
  tag,
  hint,
  lead,
  children,
}: {
  title: React.ReactNode;
  /** id переключателя, которому подпись служит `label`. */
  titleFor?: string;
  tag?: React.ReactNode;
  hint?: React.ReactNode;
  /** Картинка перед подписью. */
  lead?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const Title = titleFor === undefined ? "span" : "label";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
      {lead}
      <div
        className={`min-w-0 ${lead === undefined ? "flex-[1_1_180px]" : "flex-[1_1_120px]"}`}
      >
        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#eef1ff]">
          <Title
            {...(titleFor !== undefined && { htmlFor: titleFor })}
            className="min-w-0 break-words"
          >
            {title}
          </Title>
          {tag}
        </div>
        {hint !== undefined && (
          <p className="text-[13px] break-words text-[#8a90a8]">{hint}</p>
        )}
      </div>
      {children}
    </div>
  );
}

export function Stat({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] text-[#8a90a8]">{label}</span>
      <span className="text-lg font-bold text-[#eef1ff]">{value}</span>
    </div>
  );
}
