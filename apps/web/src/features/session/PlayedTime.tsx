import { useEffect, useState } from "react";
import { formatClock } from "@/shared/lib/formatTime";
import { cn } from "@/shared/lib/utils";

/**
 * `seconds` с сервера (`SessionView.playedSeconds`), пришедшее в момент `at` (`Date.now()`);
 * при `running` между обновлениями досчитываем сами.
 */
export type PlayedClock = { seconds: number; at: number; running: boolean };

const CLOCK_TICK_MS = 1_000;

export function PlayedTime({
  played,
  className,
}: {
  played: PlayedClock;
  className?: string;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!played.running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [played.running]);
  const extra = played.running
    ? Math.max(0, Math.floor((now - played.at) / 1000))
    : 0;
  return (
    <span className={cn("tabular-nums", className)} title="Игровое время">
      {formatClock(played.seconds + extra)}
    </span>
  );
}
