// Свой сбор, а не общий с `StatsOverlay`: раз в секунду перерисовываются только эти три числа.
import type { LagCause } from "@/shared/lib/lag";
import { cn } from "@/shared/lib/utils";
import type { SelkiesBridge } from "../selkiesBridge";
import { formatStat } from "../Sparkline";
import { BAD_PING_MS } from "../streamStats";
import { useStreamStats } from "../useStreamStats";

function Stat({
  value,
  unit,
  bad = false,
}: {
  value: number | null | undefined;
  unit: string;
  bad?: boolean;
}) {
  return (
    <div className="w-[92px]">
      <strong
        className={cn(
          "block text-3xl leading-none font-bold tracking-tight",
          bad && "text-brand-warn",
        )}
      >
        {formatStat(value)}
      </strong>
      <span className="text-sm text-brand-muted">{unit}</span>
    </div>
  );
}

export function DeskStats({
  bridge,
  frameGeneration,
  causes,
}: {
  bridge: SelkiesBridge;
  frameGeneration: number;
  causes: ReadonlyArray<LagCause> | null;
}) {
  const stats = useStreamStats(bridge, frameGeneration, "short");
  const latest = stats?.latest ?? null;
  const ping = latest?.rttMs ?? null;
  const cause = causes?.[0]?.text;
  return (
    <div className="flex h-[88px] shrink-0 flex-col justify-center border-l border-white/10 pl-7 tabular-nums">
      <div className="flex">
        <Stat value={stats?.fps} unit="FPS" />
        <Stat
          value={ping}
          unit="мс"
          bad={ping !== null && ping > BAD_PING_MS}
        />
        <Stat value={latest?.mbps} unit="Мбит/с" />
      </div>
      {cause !== undefined && (
        <p
          title={cause}
          className="mt-1.5 w-[276px] truncate text-xs font-semibold text-brand-warn"
        >
          {cause}
        </p>
      )}
    </div>
  );
}
