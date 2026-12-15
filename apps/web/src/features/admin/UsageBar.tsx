export function UsageBar({
  label,
  value,
  share,
  extra = 0,
}: {
  label: string;
  value: string;
  /** Доля 0…1; `null` — значения нет, полоса пустая. */
  share: number | null;
  extra?: number;
}) {
  const pct = (x: number) => `${Math.min(100, Math.max(0, x * 100))}%`;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>{label}</span>
        <span className="text-xs text-muted-foreground">{value}</span>
      </div>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="bg-primary" style={{ width: pct(share ?? 0) }} />
        {extra > 0 && (
          <div className="bg-primary/30" style={{ width: pct(extra) }} />
        )}
      </div>
    </div>
  );
}
