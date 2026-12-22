// Данные графика сессии: замеры браузера и кадры игры на одной оси времени. Без React и DOM.
import {
  type GameFrames,
  type SessionHealth,
  STREAM_POINT_SECONDS,
} from "@cg/rpc";
import {
  type LagCause,
  lagCauses,
  type LagKind,
  lagKinds,
  type LagMeasures,
} from "@/shared/lib/lag";

const STEP_MS = STREAM_POINT_SECONDS * 1000;
/** Браузер и агент меряют с одним шагом, но в разной фазе. */
const NEAR_MS = STEP_MS * 1.5;
/** Промежуток без точек длиннее — данных не было: линия рвётся, плохое место кончается. */
const HOLE_MS = STEP_MS * 2.5;

const noMeasures: LagMeasures = {
  fps: null,
  encodedFps: null,
  lossPercent: null,
  rttMs: null,
  jitterMs: null,
  decodeMs: null,
  framesDropped: null,
  gpuPercent: null,
  cpuPercent: null,
};

export type HealthCell = {
  readonly at: number;
  /** `null` — браузер в это время молчал. */
  readonly stream: LagMeasures | null;
  readonly game: GameFrames | null;
  readonly causes: ReadonlyArray<LagCause>;
};

/** Ближайший по времени элемент отсортированного ряда, не дальше `NEAR_MS`. */
const nearest = <A extends { readonly at: number }>(
  sorted: ReadonlyArray<A>,
  at: number,
): A | null => {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]!.at < at) low = middle + 1;
    else high = middle;
  }
  const best = [sorted[low - 1], sorted[low]]
    .filter((item) => item !== undefined)
    .sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0];
  return best !== undefined && Math.abs(best.at - at) <= NEAR_MS ? best : null;
};

export function healthCells(health: SessionHealth): ReadonlyArray<HealthCell> {
  const stream = health.stream.map((p) => ({ ...p, at: Date.parse(p.at) }));
  const game = health.game.map((p) => ({ ...p, at: Date.parse(p.at) }));
  const cell = (
    at: number,
    measures: LagMeasures | null,
    frames: GameFrames | null,
  ): HealthCell => ({
    at,
    stream: measures,
    game: frames,
    causes: lagCauses(measures ?? noMeasures, frames),
  });
  return [
    ...stream.map((point) => cell(point.at, point, nearest(game, point.at))),
    ...game
      .filter((frames) => nearest(stream, frames.at) === null)
      .map((frames) => cell(frames.at, null, frames)),
  ].sort((a, b) => a.at - b.at);
}

export type HealthSpan = {
  readonly kind: LagKind;
  readonly from: number;
  readonly to: number;
  /** Худший замер места. */
  readonly text: string;
};

/** Плохие места по порядку. Одна хорошая точка между плохими место не рвёт. */
export function healthSpans(
  cells: ReadonlyArray<HealthCell>,
): ReadonlyArray<HealthSpan> {
  const spans: Array<HealthSpan & { severity: number }> = [];
  const open = new Map<LagKind, number>();
  for (const { at, causes } of cells)
    for (const { kind, text, severity } of causes) {
      const index = open.get(kind);
      const last = index === undefined ? undefined : spans[index];
      const to = at + STEP_MS;
      if (index === undefined || last === undefined || at > last.to + NEAR_MS) {
        open.set(kind, spans.length);
        spans.push({ kind, from: at, to, text, severity });
      } else
        spans[index] = {
          ...last,
          to,
          ...(severity > last.severity ? { text, severity } : {}),
        };
    }
  return spans.map(({ severity: _, ...span }) => span);
}

/** Доля измеренного времени с каждой причиной, 0…1. */
export function healthShares(
  cells: ReadonlyArray<HealthCell>,
): Record<LagKind, number> {
  const share = (kind: LagKind) =>
    cells.length === 0
      ? 0
      : cells.filter(({ causes }) => causes.some((c) => c.kind === kind))
          .length / cells.length;
  return {
    network: share("network"),
    device: share("device"),
    server: share("server"),
    game: share("game"),
  };
}

export type HealthColumn = {
  readonly from: number;
  readonly to: number;
  /** Перед столбцом данных не было. */
  readonly afterHole: boolean;
  readonly gameFps: number | null;
  readonly fps: number | null;
  readonly lossPercent: number | null;
  readonly rttMs: number | null;
  readonly decodeMs: number | null;
  readonly gpuPercent: number | null;
  readonly cpuPercent: number | null;
  readonly kinds: ReadonlyArray<LagKind>;
  readonly texts: ReadonlyArray<string>;
};

const worst = (
  values: ReadonlyArray<number | null | undefined>,
  pick: (...numbers: Array<number>) => number,
): number | null => {
  const known = values.filter((v) => v !== null && v !== undefined);
  return known.length === 0 ? null : pick(...known);
};

/** Не больше `limit` столбцов; в каждом — худшее из сжатых в него точек. */
export function healthColumns(
  cells: ReadonlyArray<HealthCell>,
  limit: number,
): ReadonlyArray<HealthColumn> {
  const size = Math.max(1, Math.ceil(cells.length / limit));
  const columns: Array<HealthColumn> = [];
  for (let i = 0; i < cells.length; i += size) {
    const group = cells.slice(i, i + size);
    const first = group[0]!;
    const previous = cells[i - 1];
    const causes = group.flatMap((cell) => cell.causes);
    const max = (pick: (m: LagMeasures) => number | null) =>
      worst(
        group.map(({ stream }) => stream && pick(stream)),
        Math.max,
      );
    columns.push({
      from: first.at,
      to: group.at(-1)!.at + STEP_MS,
      afterHole: previous !== undefined && first.at - previous.at > HOLE_MS,
      gameFps: worst(
        group.map(({ game }) => game?.fps),
        Math.min,
      ),
      fps: worst(
        group.map(({ stream }) => stream?.fps),
        Math.min,
      ),
      lossPercent: max((m) => m.lossPercent),
      rttMs: max((m) => m.rttMs),
      decodeMs: max((m) => m.decodeMs),
      gpuPercent: max((m) => m.gpuPercent),
      cpuPercent: max((m) => m.cpuPercent),
      kinds: lagKinds.filter((kind) => causes.some((c) => c.kind === kind)),
      texts: lagKinds.flatMap((kind) => {
        const [top] = causes
          .filter((cause) => cause.kind === kind)
          .sort((a, b) => b.severity - a.severity);
        return top === undefined ? [] : [top.text];
      }),
    });
  }
  return columns;
}
