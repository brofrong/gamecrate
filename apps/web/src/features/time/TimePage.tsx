// Дневник месяца. `month` живёт в адресе, не в стейте, чтобы пережить перезагрузку страницы.
import { TimeMonth, type TimeSummary } from "@cg/rpc";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { useBrand } from "@/brands";
import { PlanPanel } from "@/features/plans";
import { accountPlanAtom } from "@/features/plans/rpc";
import { AchievementsPanel } from "@/features/time/AchievementsPanel";
import { DayFeed } from "@/features/time/DayFeed";
import {
  activityText,
  comparison,
  planForecast,
  styleFacts,
  toDiary,
} from "@/features/time/diary";
import { MonthGames } from "@/features/time/MonthGames";
import { MonthHero } from "@/features/time/MonthHero";
import { PlayCalendar } from "@/features/time/PlayCalendar";
import { timeSummaryAtom } from "@/features/time/rpc";
import { ShareDialog } from "@/features/time/ShareDialog";
import { StylePanel } from "@/features/time/StylePanel";
import { appTimeRoute } from "@/routes/app";
import { currentMonth, formatMonth, monthShift } from "@/shared/lib/formatTime";
import { useStalled } from "@/shared/lib/useStalled";
import { Button } from "@/shared/ui/button";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { Skeleton } from "@/shared/ui/skeleton";

const isTimeMonth = Schema.is(TimeMonth);

function MonthSwitcher({
  month,
  last,
  onChange,
}: {
  month: string;
  last: string;
  onChange: (month: string) => void;
}) {
  return (
    <div className="flex items-center gap-2 font-semibold text-[#eef1ff]">
      <Button
        size="icon"
        variant="secondary"
        aria-label="Предыдущий месяц"
        onClick={() => onChange(monthShift(month, -1))}
      >
        <ChevronLeft />
      </Button>
      <span className="min-w-36 text-center">{formatMonth(month)}</span>
      <Button
        size="icon"
        variant="secondary"
        aria-label="Следующий месяц"
        disabled={month === last}
        onClick={() => onChange(monthShift(month, 1))}
      >
        <ChevronRight />
      </Button>
    </div>
  );
}

function DiarySkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-6">
      <Skeleton className="h-[320px] rounded-[22px] md:h-[360px]" />
      <Skeleton className="h-80 rounded-[20px]" />
    </div>
  );
}

function EmptyMonth({ shortLaunches }: { shortLaunches: number }) {
  return (
    <div className="flex flex-col items-start gap-4 rounded-[22px] bg-[#13161d] p-6 md:p-9">
      <div className="flex flex-col gap-1">
        <p className="text-xl font-bold text-[#eef1ff]">
          В этом месяце ты ещё не играл
        </p>
        <p className="text-[#aab0c6]">
          {shortLaunches > 0
            ? "Были только запуски короче минуты. Сыграй подольше, и здесь появится дневник."
            : "Сыграй, и здесь появятся итоги, календарь и любимые игры."}
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button asChild>
          <Link to="/app">Мои игры</Link>
        </Button>
        <Button asChild variant="secondary">
          <Link to="/app/trending">Что сейчас в тренде</Link>
        </Button>
      </div>
    </div>
  );
}

function MonthDiary({ summary, now }: { summary: TimeSummary; now: Date }) {
  const { month } = summary;
  const isCurrent = month === currentMonth(now);
  const { name: brandName } = useBrand();
  const plan = useAtomValue(accountPlanAtom);
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [sharing, setSharing] = useState(false);
  const diary = toDiary(summary);
  const [topGame] = diary.games;
  if (topGame === undefined)
    return <EmptyMonth shortLaunches={diary.shortLaunches} />;

  const activity = activityText(diary);
  const forecast =
    isCurrent && AsyncResult.isSuccess(plan)
      ? planForecast(plan.value, diary, now)
      : null;
  const monthName = formatMonth(month).split(" ")[0]?.toLowerCase() ?? "";

  return (
    <>
      <MonthHero
        topGame={topGame}
        totalMinutes={summary.totalMinutes}
        activity={activity}
        compared={comparison(summary, now)}
        onShare={() => setSharing(true)}
      />
      <MonthGames games={diary.games} totalMinutes={summary.totalMinutes} />
      {/* На телефоне календарь идёт перед дневником, которым он управляет. Вторая строка `1fr`:
          длинный дневник иначе растянул бы строку календаря. */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(340px,420px)] lg:grid-rows-[auto_1fr]">
        <div className="min-w-0 lg:col-start-2">
          <PlayCalendar
            month={month}
            minutesByDay={diary.minutesByDay}
            today={isCurrent ? now.getDate() : null}
            selected={selectedDay}
            onSelect={setSelectedDay}
          />
        </div>
        <div className="min-w-0 lg:col-start-1 lg:row-span-2 lg:row-start-1">
          <DayFeed
            month={month}
            visits={diary.visits}
            games={summary.byGame}
            minutesByDay={diary.minutesByDay}
            shortLaunches={diary.shortLaunches}
            selectedDay={selectedDay}
            onResetDay={() => setSelectedDay(null)}
            now={now}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-4 lg:col-start-2">
          <StylePanel facts={styleFacts(diary, month)} />
          {isCurrent && AsyncResult.isSuccess(plan) && (
            <PlanPanel plan={plan.value}>
              {forecast !== null && (
                <p className="text-sm text-[#cfd3e6]">{forecast}</p>
              )}
            </PlanPanel>
          )}
          <AchievementsPanel month={month} now={now} />
        </div>
      </div>
      <ShareDialog
        open={sharing}
        onOpenChange={setSharing}
        fileName={`${brandName}-${month}.png`}
        card={{
          brandName,
          title: `Мой ${monthName}`,
          totalMinutes: summary.totalMinutes,
          activity,
          games: diary.games,
          site: window.location.host,
        }}
      />
    </>
  );
}

export function TimePage() {
  const search = appTimeRoute.useSearch();
  const navigate = appTimeRoute.useNavigate();
  const now = new Date();
  const last = currentMonth(now);
  // Месяц из адреса может быть любой строкой; будущего месяца ещё нет.
  const month =
    search.month !== undefined &&
    isTimeMonth(search.month) &&
    search.month <= last
      ? search.month
      : last;

  const result = useAtomValue(timeSummaryAtom(month));
  const refresh = useAtomRefresh(timeSummaryAtom(month));
  const [stalled, restartWait] = useStalled(AsyncResult.isInitial(result));

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-[#eef1ff]">Время</h1>
        <MonthSwitcher
          month={month}
          last={last}
          onChange={(target) =>
            void navigate({ to: "/app/time", search: { month: target } })
          }
        />
      </div>
      {AsyncResult.isSuccess(result) ? (
        <MonthDiary key={month} summary={result.value} now={now} />
      ) : AsyncResult.isFailure(result) || stalled ? (
        <ServerUnreachable
          onRetry={() => {
            restartWait();
            refresh();
          }}
        />
      ) : (
        <DiarySkeleton />
      )}
    </>
  );
}
