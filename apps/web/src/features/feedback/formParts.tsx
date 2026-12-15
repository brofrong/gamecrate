import { FEEDBACK_MAX_TEXT } from "@cg/rpc";
import { Star } from "lucide-react";
import type * as React from "react";
import { cn } from "@/shared/lib/utils";

export function Question({
  title,
  hint,
  children,
  onActivate,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
  onActivate?: () => void;
}) {
  return (
    <fieldset
      className="flex min-w-0 flex-col gap-3"
      onFocusCapture={onActivate}
      onPointerDownCapture={onActivate}
    >
      <legend className="mb-3 text-[15px] font-semibold text-[#eef1ff]">
        {title}
        {hint && (
          <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
            {hint}
          </span>
        )}
      </legend>
      {children}
    </fieldset>
  );
}

export function TextArea({
  value,
  onChange,
  placeholder,
  rows = 3,
  ariaLabel,
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
  ariaLabel?: string;
  autoFocus?: boolean;
}) {
  return (
    <textarea
      value={value}
      rows={rows}
      maxLength={FEEDBACK_MAX_TEXT}
      placeholder={placeholder}
      aria-label={ariaLabel}
      autoFocus={autoFocus}
      onChange={(event) => onChange(event.target.value)}
      className="w-full resize-y rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-sm text-[#eef1ff] outline-none transition-colors placeholder:text-[#5d6378] focus-visible:border-primary/60 focus-visible:ring-[3px] focus-visible:ring-primary/20"
    />
  );
}

export function Chip({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors",
        selected
          ? "border-primary bg-primary/15 text-[#eef1ff]"
          : "border-white/10 bg-white/[0.03] text-[#a9afc4] hover:border-white/20 hover:text-[#eef1ff]",
      )}
    >
      {children}
    </button>
  );
}

/** Один вариант из нескольких; повторное нажатие снимает выбор — все вопросы необязательны. */
export function SingleChoice<T extends string>({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<readonly [T, string]>;
  value: T | null;
  onChange: (value: T | null) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(([option, label]) => (
        <Chip
          key={option}
          selected={value === option}
          onClick={() => onChange(value === option ? null : option)}
        >
          {label}
        </Chip>
      ))}
    </div>
  );
}

export function StarRating({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Оценка" className="flex gap-1.5">
      {[1, 2, 3, 4, 5].map((n) => {
        const lit = value !== null && n <= value;
        return (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n} из 5`}
            onClick={() => onChange(value === n ? null : n)}
            className="rounded-lg p-1 transition-transform hover:scale-110 focus-visible:ring-[3px] focus-visible:ring-primary/30 focus-visible:outline-none"
          >
            <Star
              aria-hidden
              className={cn(
                "size-8 transition-colors",
                lit
                  ? "fill-amber-400 text-amber-400"
                  : "text-[#3a3f4f] hover:text-[#5d6378]",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}

/** Звёзды только для показа (админка). */
export function Stars({ value }: { value: number }) {
  return (
    <span aria-label={`Оценка ${value} из 5`} className="inline-flex gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          aria-hidden
          className={cn(
            "size-4",
            n <= value
              ? "fill-amber-400 text-amber-400"
              : "text-muted-foreground/40",
          )}
        />
      ))}
    </span>
  );
}
