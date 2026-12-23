import { CalendarDays } from "lucide-react";
import { calendarWeeks, dayLevel, dayName } from "@/features/time/diary";
import { formatMinutes } from "@/shared/lib/formatTime";
import { cn } from "@/shared/lib/utils";
import { Panel, PanelHeader } from "@/shared/shell/Panel";

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"] as const;

const LEVEL_CLASS = [
  "bg-white/5 text-[#8a90a8]",
  "bg-brand-accent/25 text-[#eef1ff]",
  "bg-brand-accent/45 text-white",
  "bg-brand-accent/70 text-[#05060f]",
  "bg-brand-accent text-[#05060f]",
] as const;

export function PlayCalendar({
  month,
  minutesByDay,
  today,
  selected,
  onSelect,
}: {
  month: string;
  minutesByDay: ReadonlyMap<number, number>;
  /** Сегодняшнее число; `null` — показан прошедший месяц. */
  today: number | null;
  selected: number | null;
  /** Повторное нажатие на выбранный день снимает выбор. */
  onSelect: (day: number | null) => void;
}) {
  return (
    <Panel>
      <PanelHeader
        icon={<CalendarDays className="size-4" />}
        title="Когда играл"
      />
      <div className="flex flex-col gap-1.5">
        <div aria-hidden className="grid grid-cols-7 gap-1.5">
          {WEEKDAYS.map((weekday) => (
            <span
              key={weekday}
              className="text-center text-xs font-medium text-[#8a90a8]"
            >
              {weekday}
            </span>
          ))}
        </div>
        {calendarWeeks(month).map((week, index) => (
          <div key={`week-${index}`} className="grid grid-cols-7 gap-1.5">
            {week.map((day, cell) => {
              if (day === null) return <span key={`empty-${cell}`} />;
              const minutes = minutesByDay.get(day) ?? 0;
              const active = selected === day;
              return (
                <button
                  key={day}
                  type="button"
                  disabled={minutes === 0}
                  aria-pressed={active}
                  aria-label={`${dayName(month, day)}: ${minutes === 0 ? "не играл" : formatMinutes(minutes)}`}
                  title={minutes === 0 ? undefined : formatMinutes(minutes)}
                  onClick={() => onSelect(active ? null : day)}
                  className={cn(
                    "flex h-11 items-center justify-center rounded-lg text-sm font-semibold tabular-nums outline-none transition focus-visible:ring-2 focus-visible:ring-white enabled:cursor-pointer enabled:hover:brightness-125",
                    LEVEL_CLASS[dayLevel(minutes)],
                    today !== null && day > today && "opacity-40",
                    day === today && "ring-1 ring-white/50",
                    active && "ring-2 ring-white",
                  )}
                >
                  {day}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </Panel>
  );
}
