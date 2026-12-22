// Дорожки причин и ряды замеров на общей оси времени. У каждого ряда своя шкала, поэтому это
// отдельные графики друг под другом, а не две оси на одном.
import {
  type KeyboardEvent,
  type PointerEvent,
  useMemo,
  useState,
} from "react";
import { formatMoscowClock } from "@/features/admin/adminFormat";
import {
  type HealthCell,
  type HealthColumn,
  healthColumns,
} from "@/features/admin/sessionHealthModel";
import {
  BAD_GAME_FPS,
  BAD_LOSS_PERCENT,
  BAD_RTT_MS,
  type LagKind,
  lagKinds,
  SLOW_DECODE_MS,
} from "@/shared/lib/lag";

const MAX_COLUMNS = 240;
const WIDTH = 1000;
const HEIGHT = 48;

/** Проверены валидатором палитры на фоне карточки: контраст и дальтонизм. */
const FIRST = "#338ced";
const SECOND = "#e76624";
/** Дорожки причин — не ряд данных, поэтому цвет вне пары рядов; название всегда рядом. */
const BAD = "#dc3c3d";

const laneTitles: Record<LagKind, string> = {
  network: "Сеть",
  device: "Компьютер",
  server: "Сервер",
  game: "Игра",
};

type Series = {
  readonly name: string;
  readonly color: string;
  readonly pick: (column: HealthColumn) => number | null;
};

type Row = {
  readonly title: string;
  readonly unit: string;
  /** Верх шкалы, пока данные не выше. */
  readonly top: number;
  readonly limit?: number;
  readonly series: ReadonlyArray<Series>;
};

const rows: ReadonlyArray<Row> = [
  {
    title: "Кадры в секунду",
    unit: "",
    top: 60,
    limit: BAD_GAME_FPS,
    series: [
      { name: "игра показала", color: FIRST, pick: (c) => c.gameFps },
      { name: "дошло до игрока", color: SECOND, pick: (c) => c.fps },
    ],
  },
  {
    title: "Потери в сети",
    unit: " %",
    top: 5,
    limit: BAD_LOSS_PERCENT,
    series: [{ name: "потери", color: FIRST, pick: (c) => c.lossPercent }],
  },
  {
    title: "Пинг",
    unit: " мс",
    top: 120,
    limit: BAD_RTT_MS,
    series: [{ name: "пинг", color: FIRST, pick: (c) => c.rttMs }],
  },
  {
    title: "Распаковка кадра у игрока",
    unit: " мс",
    top: 20,
    limit: SLOW_DECODE_MS,
    series: [{ name: "распаковка", color: FIRST, pick: (c) => c.decodeMs }],
  },
  {
    title: "Загрузка сервера",
    unit: " %",
    top: 100,
    series: [
      { name: "видеокарта", color: FIRST, pick: (c) => c.gpuPercent },
      { name: "процессор", color: SECOND, pick: (c) => c.cpuPercent },
    ],
  },
];

const number = (value: number | null) =>
  value === null
    ? "—"
    : value.toLocaleString("ru-RU", { maximumFractionDigits: 1 });

const round = (value: number) => Math.round(value * 10) / 10;

/** Разрыв — где значения нет или данных не было. */
function linePath(
  columns: ReadonlyArray<HealthColumn>,
  x: (at: number) => number,
  y: (value: number) => number,
  pick: Series["pick"],
): string {
  let path = "";
  let drawing = false;
  for (const column of columns) {
    const value = pick(column);
    if (value === null) {
      drawing = false;
      continue;
    }
    const middle = (column.from + column.to) / 2;
    path += `${drawing && !column.afterHole ? "L" : "M"}${round(x(middle))},${round(y(value))}`;
    drawing = true;
  }
  return path;
}

export function SessionHealthChart({
  cells,
}: {
  /** Не пусто. */
  cells: ReadonlyArray<HealthCell>;
}) {
  const columns = useMemo(() => healthColumns(cells, MAX_COLUMNS), [cells]);
  const [selected, setSelected] = useState<number | null>(null);

  const start = columns[0]!.from;
  const end = columns.at(-1)!.to;
  const share = (at: number) => (at - start) / (end - start);
  const x = (at: number) => share(at) * WIDTH;
  const current = selected === null ? undefined : columns[selected];
  const seconds = Math.round((columns[0]!.to - start) / 1000);

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const at =
      start + ((event.clientX - rect.left) / rect.width) * (end - start);
    const middle = (c: HealthColumn) => (c.from + c.to) / 2;
    let best = 0;
    columns.forEach((column, i) => {
      if (Math.abs(middle(column) - at) < Math.abs(middle(columns[best]!) - at))
        best = i;
    });
    setSelected(best);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    setSelected((i) =>
      Math.min(columns.length - 1, Math.max(0, (i ?? -1) + step)),
    );
  };

  return (
    <div className="grid gap-3 text-xs">
      <div aria-live="polite" className="min-h-9 rounded-md bg-muted px-3 py-2">
        {current === undefined ? (
          <span className="text-muted-foreground">
            Наведите на график, чтобы увидеть замеры
          </span>
        ) : (
          <>
            <span className="font-semibold tabular-nums">
              {formatMoscowClock(current.from)}
            </span>{" "}
            {current.texts.length === 0
              ? "лагов нет"
              : current.texts.join(" · ")}
          </>
        )}
      </div>

      <div
        role="group"
        aria-label="График сессии, стрелки влево и вправо — по времени"
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="relative grid gap-3 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="grid gap-1">
          {lagKinds.map((kind) => (
            <div key={kind} className="relative h-4 rounded-xs bg-muted/60">
              <svg
                role="img"
                aria-label={`Лаги: ${laneTitles[kind]}`}
                viewBox={`0 0 ${WIDTH} 16`}
                preserveAspectRatio="none"
                className="absolute inset-0 size-full"
              >
                {columns
                  .filter((column) => column.kinds.includes(kind))
                  .map((column) => (
                    <rect
                      key={column.from}
                      data-kind={kind}
                      x={x(column.from)}
                      width={x(column.to) - x(column.from)}
                      y={0}
                      height={16}
                      fill={BAD}
                      shapeRendering="crispEdges"
                    />
                  ))}
              </svg>
              <span className="pointer-events-none absolute top-0 left-1.5 leading-4 [text-shadow:0_0_3px_black,0_0_3px_black]">
                {laneTitles[kind]}
              </span>
            </div>
          ))}
        </div>

        {rows.map(({ title, unit, top, limit, series }) => {
          const max = Math.max(
            top,
            ...columns.flatMap((c) => series.map(({ pick }) => pick(c) ?? 0)),
          );
          // Линия в 2 px не режется краем.
          const y = (value: number) => 2 + (1 - value / max) * (HEIGHT - 4);
          return (
            <div key={title} className="grid gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span>
                  <span className="font-medium">{title}</span>{" "}
                  <span className="text-muted-foreground tabular-nums">
                    0–{number(max)}
                    {unit}
                  </span>
                </span>
                <span className="flex flex-wrap gap-x-4 text-muted-foreground tabular-nums">
                  {series.map(({ name, color, pick }) => (
                    <span key={name} className="flex items-center gap-1.5">
                      {series.length > 1 && (
                        <span
                          aria-hidden
                          className="h-0.5 w-3 rounded-full"
                          style={{ background: color }}
                        />
                      )}
                      {series.length > 1 && name}
                      {current !== undefined && (
                        <span className="font-semibold text-foreground">
                          {number(pick(current))}
                          {pick(current) !== null && unit}
                        </span>
                      )}
                    </span>
                  ))}
                </span>
              </div>
              <div className="relative">
                <svg
                  role="img"
                  aria-label={title}
                  viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                  preserveAspectRatio="none"
                  className="block h-12 w-full border-b border-border"
                >
                  {limit !== undefined && (
                    <line
                      x1={0}
                      x2={WIDTH}
                      y1={y(limit)}
                      y2={y(limit)}
                      className="stroke-muted-foreground"
                      strokeWidth={1.5}
                      strokeDasharray="6 4"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                  {series.map(({ name, color, pick }) => (
                    <path
                      key={name}
                      d={linePath(columns, x, y, pick)}
                      fill="none"
                      stroke={color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </svg>
                {limit !== undefined && (
                  <span
                    className="pointer-events-none absolute left-0 -translate-y-full text-[10px] text-muted-foreground [text-shadow:0_0_3px_black]"
                    style={{ top: `${(y(limit) / HEIGHT) * 100}%` }}
                  >
                    порог {limit}
                    {unit}
                  </span>
                )}
              </div>
            </div>
          );
        })}

        <div className="flex justify-between text-muted-foreground tabular-nums">
          {[0, 0.25, 0.5, 0.75, 1].map((part) => (
            <span key={part}>
              {formatMoscowClock(start + part * (end - start))}
            </span>
          ))}
        </div>

        {/* Поверх всех рядов: наведение ищет время, а не линию толщиной 2 px. */}
        <div
          data-testid="health-pointer"
          className="absolute inset-0"
          onPointerMove={onPointerMove}
          onPointerLeave={() => setSelected(null)}
        >
          {current !== undefined && (
            <div
              className="pointer-events-none absolute inset-y-0 w-px bg-foreground/60"
              style={{
                left: `${share((current.from + current.to) / 2) * 100}%`,
              }}
            />
          )}
        </div>
      </div>

      <p className="text-muted-foreground">
        Время московское.
        {seconds > 5 && ` Точка — худшее за ${seconds} с.`}
      </p>
    </div>
  );
}
