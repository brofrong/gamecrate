import type { AchievementProgress } from "@cg/rpc";

export function ProgressBar({ progress }: { progress: AchievementProgress }) {
  return (
    // Рядом всегда стоит то же число словами.
    <span
      aria-hidden
      className="block h-1.5 overflow-hidden rounded-full bg-[#2a2f3f]"
    >
      <span
        className="block h-full rounded-full bg-brand-gradient"
        style={{ width: `${(progress.value / progress.target) * 100}%` }}
      />
    </span>
  );
}
