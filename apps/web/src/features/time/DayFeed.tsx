import { isEgsAppId, type TimeSummary } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { History, X } from "lucide-react";
import { useState } from "react";
import { dayName, type Visit } from "@/features/time/diary";
import { formatMinutes, formatRelativeDate } from "@/shared/lib/formatTime";
import { headerUrl } from "@/shared/lib/gameHero";
import { pluralize } from "@/shared/lib/plural";
import { Panel, PanelHeader } from "@/shared/shell/Panel";
import { Artwork } from "@/shared/ui/Artwork";
import { Button } from "@/shared/ui/button";

const VISIBLE_VISITS = 15;

const clock = (date: Date) =>
  `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

const byDay = (visits: ReadonlyArray<Visit>) => {
  const days = new Map<number, Visit[]>();
  for (const visit of visits)
    days.set(visit.day, [...(days.get(visit.day) ?? []), visit]);
  return [...days.entries()];
};

function VisitRow({ visit, coverUrl }: { visit: Visit; coverUrl: string }) {
  return (
    <li data-testid="time-visit" className="flex items-center gap-3 py-2">
      <div className="aspect-[460/215] w-[92px] shrink-0 overflow-hidden rounded-lg bg-[#1a1d26]">
        <Artwork
          sources={[
            isEgsAppId(visit.appId) ? null : headerUrl(visit.appId),
            coverUrl,
          ]}
          name={visit.name}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <Link
          to="/app/game/$appId"
          params={{ appId: visit.appId }}
          className="truncate text-sm font-semibold text-[#eef1ff] hover:text-brand-accent"
        >
          {visit.name}
        </Link>
        <span className="text-xs text-[#8a90a8] tabular-nums">
          {clock(visit.startedAt)}–{clock(visit.endedAt)}
          {visit.launches > 1 &&
            ` · ${visit.launches} ${pluralize(visit.launches, "запуск", "запуска", "запусков")}`}
        </span>
      </div>
      <span className="shrink-0 text-sm font-semibold text-[#cfd3e6] tabular-nums">
        {formatMinutes(visit.minutes)}
      </span>
    </li>
  );
}

export function DayFeed({
  month,
  visits,
  games,
  minutesByDay,
  shortLaunches,
  selectedDay,
  onResetDay,
  now,
}: {
  month: string;
  visits: ReadonlyArray<Visit>;
  games: TimeSummary["byGame"];
  minutesByDay: ReadonlyMap<number, number>;
  shortLaunches: number;
  selectedDay: number | null;
  onResetDay: () => void;
  now: Date;
}) {
  const [expanded, setExpanded] = useState(false);
  const covers = new Map(games.map((game) => [game.appId, game.coverUrl]));
  const shown =
    selectedDay === null
      ? visits
      : visits.filter((visit) => visit.day === selectedDay);
  const visible = expanded ? shown : shown.slice(0, VISIBLE_VISITS);
  const hidden = shown.length - visible.length;

  return (
    <Panel>
      <PanelHeader
        icon={<History className="size-4" />}
        title="Дневник"
        pill={
          selectedDay !== null && (
            <Button
              size="sm"
              variant="secondary"
              aria-label="Показать все дни"
              onClick={onResetDay}
            >
              {dayName(month, selectedDay)}
              <X />
            </Button>
          )
        }
      />
      <div className="flex flex-col gap-4">
        {byDay(visible).map(([day, dayVisits]) => (
          <section key={day} aria-label={dayName(month, day)}>
            <h3 className="flex items-baseline justify-between gap-3 border-b border-white/10 pb-1.5 text-sm font-semibold text-[#cfd3e6]">
              <span className="first-letter:uppercase">
                {formatRelativeDate(
                  dayVisits[0]?.startedAt.toISOString() ?? "",
                  now,
                )}
              </span>
              <span className="font-normal text-[#8a90a8] tabular-nums">
                {formatMinutes(minutesByDay.get(day) ?? 0)}
              </span>
            </h3>
            <ul className="flex flex-col">
              {dayVisits.map((visit) => (
                <VisitRow
                  key={visit.key}
                  visit={visit}
                  coverUrl={covers.get(visit.appId) ?? ""}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {hidden > 0 && (
        <Button
          variant="outline"
          className="self-center"
          onClick={() => setExpanded(true)}
        >
          показать ещё {hidden}
        </Button>
      )}
      {shortLaunches > 0 && selectedDay === null && (
        <p className="text-sm text-[#8a90a8]">
          Не показано запусков короче минуты: {shortLaunches}
        </p>
      )}
    </Panel>
  );
}
