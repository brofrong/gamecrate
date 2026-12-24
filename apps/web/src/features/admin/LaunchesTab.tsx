import type {
  AdminLaunch,
  AdminLaunchPhase,
  AdminLaunches,
  AdminLaunchesQuery,
  AdminLaunchSummary,
} from "@cg/rpc";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as React from "react";
import {
  formatClock,
  formatShortDate,
  launchPhaseLabel,
  launchStageLabel,
  launchStepLabel,
} from "@/features/admin/adminFormat";
import { Polled } from "@/features/admin/Polled";
import { adminLaunchesAtom } from "@/features/admin/rpc";
import { pluralize } from "@/shared/lib/plural";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";

type Period = AdminLaunchesQuery["period"];
type Install = NonNullable<AdminLaunchesQuery["install"]>;
type Store = NonNullable<AdminLaunchesQuery["store"]>;
type Filters = {
  readonly install: Install | null;
  readonly store: Store | null;
  readonly appId: number | null;
};

const PERIODS: ReadonlyArray<readonly [Period, string]> = [
  ["day", "Сутки"],
  ["week", "7 дней"],
  ["month", "30 дней"],
];
const INSTALLS: ReadonlyArray<readonly [Install, string]> = [
  ["with", "С установкой"],
  ["without", "Без установки"],
];
const STORES: ReadonlyArray<readonly [Store, string]> = [
  ["steam", "Steam"],
  ["epic", "Epic"],
  ["own", "Свои"],
];

const PHASE_COLORS: Readonly<Record<AdminLaunchPhase, string>> = {
  queue: "bg-slate-400",
  cloud: "bg-sky-500",
  install: "bg-amber-500",
  afterInstall: "bg-violet-500",
  launch: "bg-emerald-500",
};

/** Меньше стольких запусков в строке сводки — медиана случайна, цифры приглушены. */
const FEW = 3;
/** Столько запусков отдаёт api (`adminLaunchesList`); сводка считается по всем. */
const LIST_LIMIT = 50;

/** Ключ семейства без `undefined`-полей: `{ period }` и `{ period, store: undefined }` — разные ключи. */
const toQuery = (period: Period, f: Filters): AdminLaunchesQuery => ({
  period,
  ...(f.install !== null && { install: f.install }),
  ...(f.store !== null && { store: f.store }),
  ...(f.appId !== null && { appId: f.appId }),
});

const selectClass =
  "h-8 rounded-md border bg-transparent px-2 text-sm text-foreground shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30";

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | null;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (value: T | null) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <select
        value={value ?? ""}
        onChange={(e) => {
          const v = e.currentTarget.value;
          onChange(options.find(([key]) => key === v)?.[0] ?? null);
        }}
        className={selectClass}
      >
        <option value="">Все</option>
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function Toolbar({
  period,
  onPeriod,
  filters,
  onFilters,
  games,
  onRefresh,
}: {
  period: Period;
  onPeriod: (period: Period) => void;
  filters: Filters;
  onFilters: (filters: Filters) => void;
  games: AdminLaunches["games"];
  onRefresh: () => void;
}) {
  // Выбранная игра может пропасть из списка при смене периода — оставляем её в селекте.
  const gameOptions: ReadonlyArray<readonly [string, string]> = [
    ...games.map((g) => [String(g.appId), g.name] as const),
    ...(filters.appId !== null && !games.some((g) => g.appId === filters.appId)
      ? [[String(filters.appId), `#${filters.appId}`] as const]
      : []),
  ];
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div
        role="group"
        aria-label="Период"
        className="flex gap-1 rounded-full bg-muted p-1"
      >
        {PERIODS.map(([value, text]) => (
          <button
            key={value}
            type="button"
            aria-pressed={period === value}
            onClick={() => onPeriod(value)}
            className={cn(
              "rounded-full px-3 py-1 text-sm font-medium transition-colors",
              period === value
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {text}
          </button>
        ))}
      </div>
      <Choice
        label="Установка"
        value={filters.install}
        options={INSTALLS}
        onChange={(install) => onFilters({ ...filters, install })}
      />
      <Choice
        label="Магазин"
        value={filters.store}
        options={STORES}
        onChange={(store) => onFilters({ ...filters, store })}
      />
      <Choice
        label="Игра"
        value={filters.appId === null ? null : String(filters.appId)}
        options={gameOptions}
        onChange={(appId) =>
          onFilters({
            ...filters,
            appId: appId === null ? null : Number(appId),
          })
        }
      />
      <Button variant="outline" size="sm" onClick={onRefresh}>
        Обновить
      </Button>
    </div>
  );
}

function Totals({ summary }: { summary: AdminLaunchSummary }) {
  const { toPlay, notPlayed, finished, topBreak } = summary;
  return (
    <div className="flex flex-col gap-1 text-sm">
      {toPlay === null ? (
        <p>Пока нет запусков, дошедших до игры</p>
      ) : (
        <p>
          До игры:{" "}
          <span className="font-semibold">
            медиана {formatClock(toPlay.medianMs)}
          </span>
          {" · "}
          <span>плохие 10% {formatClock(toPlay.p90Ms)}</span>
          {" · "}
          <span>
            {toPlay.count}{" "}
            {pluralize(toPlay.count, "запуск", "запуска", "запусков")}
          </span>
        </p>
      )}
      {notPlayed > 0 && (
        <p className="text-muted-foreground">
          <span>
            Не дошли до игры: {notPlayed} из {finished}
          </span>
          {topBreak !== null && (
            <>
              {" · чаще на «"}
              <span className="text-foreground">
                {launchStepLabel(topBreak.phase, topBreak.stage)}
              </span>
              {`» (${topBreak.count})`}
            </>
          )}
        </p>
      )}
    </div>
  );
}

function SummaryTable({ rows }: { rows: AdminLaunchSummary["rows"] }) {
  if (rows.length === 0) return null;
  const th = "px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-1.5";
  return (
    <div className="overflow-x-auto">
      <table aria-label="Время по фазам" className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={th}>Фаза / этап</th>
            <th className={th}>Медиана</th>
            <th className={th}>Плохие 10%</th>
            <th className={th}>Запусков</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const few = row.count < FEW;
            const num = cn(
              td,
              "tabular-nums",
              few && "text-muted-foreground/50",
            );
            return (
              <tr
                key={`${row.phase}:${row.stage ?? ""}`}
                className={cn(row.stage === null && "border-t")}
                title={few ? "Меньше 3 запусков — цифры случайны" : undefined}
              >
                <td
                  className={cn(
                    td,
                    row.stage === null ? "font-medium" : "pl-6",
                  )}
                >
                  {row.stage === null ? (
                    <span className="inline-flex items-center gap-2">
                      <span
                        aria-hidden
                        className={cn(
                          "size-2 rounded-full",
                          PHASE_COLORS[row.phase],
                        )}
                      />
                      {launchPhaseLabel(row.phase)}
                    </span>
                  ) : (
                    launchStageLabel(row.phase, row.stage)
                  )}
                </td>
                <td className={num}>{formatClock(row.medianMs)}</td>
                <td className={num}>{formatClock(row.p90Ms)}</td>
                <td className={num}>{row.count}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Полоса фаз: ширина отрезка пропорциональна длительности. */
function PhaseBar({ launch }: { launch: AdminLaunch }) {
  const total = launch.phases.reduce((sum, p) => sum + p.ms, 0);
  return (
    <div
      aria-hidden
      className="flex h-2 w-full min-w-24 overflow-hidden rounded-full bg-muted"
    >
      {total > 0 &&
        launch.phases.map((p, i) => (
          <div
            key={`${p.phase}:${i}`}
            className={PHASE_COLORS[p.phase]}
            style={{ width: `${(p.ms / total) * 100}%` }}
            title={`${launchPhaseLabel(p.phase)} ${formatClock(p.ms)}`}
          />
        ))}
    </div>
  );
}

function Outcome({ launch }: { launch: AdminLaunch }) {
  switch (launch.outcome) {
    case "played":
      return (
        <span className="tabular-nums">{formatClock(launch.totalMs)}</span>
      );
    case "inProgress":
      return <Badge variant="outline">идёт</Badge>;
    case "gaveUp":
      return (
        <span className="text-muted-foreground">
          {launch.brokeAt === null
            ? "не дождался"
            : `не дождался · ${launchStepLabel(launch.brokeAt.phase, launch.brokeAt.stage, launch.appId)}`}
        </span>
      );
    case "failed":
      return (
        <span className="flex flex-col">
          <span className="text-destructive">
            ошибка: {launch.failReason ?? "причина не записана"}
          </span>
          {launch.brokeAt !== null && (
            <span className="text-xs text-muted-foreground">
              на шаге:{" "}
              {launchStepLabel(
                launch.brokeAt.phase,
                launch.brokeAt.stage,
                launch.appId,
              )}
            </span>
          )}
        </span>
      );
  }
}

function PhaseDetails({ launch }: { launch: AdminLaunch }) {
  const start = Date.parse(launch.createdAt);
  return (
    <ol
      aria-label={`Фазы запуска ${launch.gameName}`}
      className="flex flex-col gap-1 px-3 pb-3 text-sm"
    >
      {launch.phases.map((p, i) => {
        const stages =
          p.phase === "install"
            ? launch.installStages
            : p.phase === "launch"
              ? launch.launchStages
              : [];
        return (
          <li key={`${p.phase}:${i}`}>
            <div className="grid grid-cols-[1fr_5rem_5rem] items-center gap-2">
              <span className="inline-flex items-center gap-2">
                <span
                  aria-hidden
                  className={cn("size-2 rounded-full", PHASE_COLORS[p.phase])}
                />
                {launchPhaseLabel(p.phase)}
              </span>
              <span className="text-muted-foreground tabular-nums">
                +{formatClock(Date.parse(p.startedAt) - start)}
              </span>
              <span className="tabular-nums">{formatClock(p.ms)}</span>
            </div>
            {stages.length > 0 && (
              <ul className="mt-1 flex flex-col gap-0.5 text-muted-foreground">
                {stages.map((s) => (
                  <li
                    key={s.stage}
                    className="grid grid-cols-[1fr_5rem_5rem] gap-2 pl-4"
                  >
                    <span>
                      {launchStageLabel(p.phase, s.stage, launch.appId)}
                    </span>
                    <span />
                    <span className="tabular-nums">{formatClock(s.ms)}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function LaunchRow({ launch }: { launch: AdminLaunch }) {
  const [open, setOpen] = React.useState(false);
  return (
    <li className="border-t">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="grid w-full grid-cols-[6.5rem_minmax(8rem,1fr)_minmax(6rem,12rem)_minmax(6rem,1fr)_minmax(8rem,1.5fr)] items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted/50"
      >
        <span className="text-muted-foreground tabular-nums">
          {formatShortDate(launch.createdAt)}
        </span>
        <span className="truncate">
          {launch.gameName}
          {launch.withInstall && (
            <span className="ml-2 text-xs text-muted-foreground">
              с установкой
            </span>
          )}
        </span>
        <span className="truncate text-muted-foreground">{launch.user}</span>
        <PhaseBar launch={launch} />
        <Outcome launch={launch} />
      </button>
      {open && <PhaseDetails launch={launch} />}
    </li>
  );
}

function Launches({ launches }: { launches: AdminLaunches["launches"] }) {
  if (launches.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        За этот период запусков нет
      </p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <ul aria-label="Запуски" className="min-w-[44rem]">
        {launches.map((launch) => (
          <LaunchRow key={launch.sessionId} launch={launch} />
        ))}
      </ul>
      {launches.length >= LIST_LIMIT && (
        <p className="mt-2 text-xs text-muted-foreground">
          Показаны последние {LIST_LIMIT}; сводка — по всем запускам периода.
        </p>
      )}
    </div>
  );
}

/** Время от «Играть» до окна игры: сводка по фазам и список последних запусков. */
export function LaunchesTab() {
  const [period, setPeriod] = React.useState<Period>("week");
  const [filters, setFilters] = React.useState<Filters>({
    install: null,
    store: null,
    appId: null,
  });
  const atom = adminLaunchesAtom(toQuery(period, filters));
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  // Пока грузится новый фильтр, список игр берём из прошлого ответа — селект не мигает.
  const lastGames = React.useRef<AdminLaunches["games"]>([]);
  const value = AsyncResult.value(result);
  if (Option.isSome(value)) lastGames.current = value.value.games;

  return (
    <div className="flex flex-col gap-6">
      <Toolbar
        period={period}
        onPeriod={setPeriod}
        filters={filters}
        onFilters={setFilters}
        games={lastGames.current}
        onRefresh={refresh}
      />
      <Polled
        result={result}
        error="Не удалось загрузить запуски"
        skeleton={<Skeleton className="h-48 w-full" />}
      >
        {(data) => (
          <>
            <Card>
              <CardHeader>
                <CardTitle>Время до игры</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <Totals summary={data.summary} />
                <SummaryTable rows={data.summary.rows} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Запуски</CardTitle>
              </CardHeader>
              <CardContent>
                <Launches launches={data.launches} />
              </CardContent>
            </Card>
          </>
        )}
      </Polled>
    </div>
  );
}
