import { cn } from "@/shared/lib/utils";

/** Точка видна только глазами, поэтому о новых говорит и подпись ссылки. */
export const sectionLabel = (
  to: string,
  label: string,
  newAchievements: boolean,
): string =>
  newAchievements && to === "/app/achievements"
    ? `${label}, есть новые`
    : label;

export function NewDot({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "absolute size-[11px] rounded-full border-2 bg-[#ff5a6e]",
        className,
      )}
    />
  );
}
