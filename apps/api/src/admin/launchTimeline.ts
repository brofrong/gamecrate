import {
  installStages as installStageOrder,
  sessionStages as sessionStageOrder,
  type InstallStage,
  type SessionStage,
  type SessionState,
} from "@cg/db";
import type {
  AdminLaunch,
  AdminLaunchPhase,
  AdminLaunchStage,
  AdminLaunchStat,
  AdminLaunchSummary,
} from "@cg/rpc";

/** Всё, что база знает об одном запуске; массивы отметок — по времени. */
export type LaunchFacts = {
  readonly sessionId: string;
  readonly appId: number;
  readonly gameName: string;
  readonly user: string;
  readonly createdAt: Date;
  readonly failReason: string | null;
  readonly states: ReadonlyArray<{
    readonly state: SessionState;
    readonly at: Date;
  }>;
  readonly stages: ReadonlyArray<{
    readonly stage: SessionStage;
    readonly at: Date;
  }>;
  readonly installStages: ReadonlyArray<{
    readonly stage: InstallStage;
    readonly at: Date;
  }>;
  /** Облачный сервер, на котором сессия оказалась; `null` — обычный сервер. */
  readonly cloud: {
    readonly createdAt: Date;
    readonly readyAt: Date | null;
  } | null;
};

/** Короче — шум (пустая очередь, мгновенный этап), в медиану не идёт. */
export const MIN_PHASE_MS = 5_000;

const PHASES: ReadonlyArray<AdminLaunchPhase> = [
  "queue",
  "cloud",
  "install",
  "afterInstall",
  "launch",
];
const FINAL: ReadonlySet<SessionState> = new Set([
  "stopping",
  "ended",
  "failed",
]);

type Segment = { phase: AdminLaunchPhase; from: number; to: number };

const phaseOf = (
  state: SessionState,
  prev: SessionState | undefined,
): AdminLaunchPhase => {
  if (state === "installing") return "install";
  if (state === "queued")
    return prev === "installing" ? "afterInstall" : "queue";
  return "launch";
};

/** Отметки этапов → длительности: каждая до следующей, обрезанные по `[from, to]`. */
const stageDurations = <S extends string>(
  marks: ReadonlyArray<{ readonly stage: S; readonly at: Date }>,
  from: number,
  to: number,
): Array<{ stage: S; ms: number }> =>
  marks.flatMap((m, i) => {
    const next = marks[i + 1]?.at.getTime() ?? to;
    const ms = Math.min(next, to) - Math.max(m.at.getTime(), from);
    return ms > 0 ? [{ stage: m.stage, ms }] : [];
  });

const splitCloud = (seg: Segment, cloud: LaunchFacts["cloud"]): Segment[] => {
  if (cloud === null) return [seg];
  const from = Math.max(seg.from, cloud.createdAt.getTime());
  const to = Math.min(seg.to, cloud.readyAt?.getTime() ?? seg.to);
  if (to <= from) return [seg];
  return [
    { phase: "queue", from: seg.from, to: from },
    { phase: "cloud", from, to },
    { phase: "queue", from: to, to: seg.to },
  ].filter((s): s is Segment => s.to > s.from);
};

export function launchTimeline(f: LaunchFacts, now: Date): AdminLaunch {
  const visible = f.stages.find((s) => s.stage === "visible");
  const final = f.states.find((s) => FINAL.has(s.state));
  const end = (visible?.at ?? final?.at ?? now).getTime();

  const merged: Segment[] = [];
  f.states.forEach((m, i) => {
    if (FINAL.has(m.state)) return;
    const from = m.at.getTime();
    const to = Math.min(f.states[i + 1]?.at.getTime() ?? end, end);
    if (from >= end) return;
    const phase = phaseOf(m.state, f.states[i - 1]?.state);
    const last = merged.at(-1);
    if (last?.phase === phase) last.to = to;
    else merged.push({ phase, from, to });
  });
  const segments = merged
    .flatMap((s, i) =>
      i === 0 && s.phase === "queue" ? splitCloud(s, f.cloud) : [s],
    )
    .filter((s) => s.to > s.from);

  const installs = segments.filter((s) => s.phase === "install");
  const launchStages = stageDurations(
    f.stages.filter((s) => s.stage !== "visible"),
    f.createdAt.getTime(),
    end,
  );
  const installStages =
    installs.length === 0
      ? []
      : stageDurations(f.installStages, installs[0]!.from, installs.at(-1)!.to);

  const outcome: AdminLaunch["outcome"] = visible
    ? "played"
    : final === undefined
      ? "inProgress"
      : final.state === "failed" || f.failReason !== null
        ? "failed"
        : "gaveUp";
  const lastPhase = segments.at(-1)?.phase;
  const brokeAt =
    (outcome === "failed" || outcome === "gaveUp") && lastPhase !== undefined
      ? {
          phase: lastPhase,
          stage:
            lastPhase === "launch"
              ? (launchStages.at(-1)?.stage ?? null)
              : lastPhase === "install"
                ? (installStages.at(-1)?.stage ?? null)
                : null,
        }
      : null;

  return {
    sessionId: f.sessionId,
    appId: f.appId,
    gameName: f.gameName,
    user: f.user,
    createdAt: f.createdAt.toISOString(),
    outcome,
    failReason: f.failReason,
    brokeAt,
    totalMs: Math.max(0, end - f.createdAt.getTime()),
    withInstall: installs.length > 0,
    phases: segments.map((s) => ({
      phase: s.phase,
      startedAt: new Date(s.from).toISOString(),
      ms: s.to - s.from,
    })),
    launchStages,
    installStages,
  };
}

/** Линейная интерполяция, как `percentile_cont` в Postgres. */
const percentile = (sorted: ReadonlyArray<number>, p: number): number => {
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const a = sorted[lo]!;
  const b = sorted[Math.ceil(pos)]!;
  return Math.round(a + (b - a) * (pos - lo));
};

const stat = (values: ReadonlyArray<number>): AdminLaunchStat => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    medianMs: percentile(sorted, 0.5),
    p90Ms: percentile(sorted, 0.9),
    count: sorted.length,
  };
};

type RowKey = { phase: AdminLaunchPhase; stage: AdminLaunchStage | null };

const ROW_KEYS: ReadonlyArray<RowKey> = PHASES.flatMap((phase): RowKey[] => [
  { phase, stage: null },
  ...(phase === "install"
    ? installStageOrder.map((stage) => ({ phase, stage }))
    : phase === "launch"
      ? sessionStageOrder
          .filter((s) => s !== "visible")
          .map((stage) => ({ phase, stage }))
      : []),
]);

const rowIndex = (k: RowKey) =>
  ROW_KEYS.findIndex((r) => r.phase === k.phase && r.stage === k.stage);

const totalsOf = (l: AdminLaunch): Map<number, number> => {
  const sums = new Map<number, number>();
  const add = (k: RowKey, ms: number) => {
    const i = rowIndex(k);
    sums.set(i, (sums.get(i) ?? 0) + ms);
  };
  for (const p of l.phases) add({ phase: p.phase, stage: null }, p.ms);
  for (const s of l.installStages)
    add({ phase: "install", stage: s.stage }, s.ms);
  for (const s of l.launchStages)
    add({ phase: "launch", stage: s.stage }, s.ms);
  return sums;
};

export function summarize(
  launches: ReadonlyArray<AdminLaunch>,
): AdminLaunchSummary {
  const played = launches.filter((l) => l.outcome === "played");
  const broken = launches.filter(
    (l) => l.outcome === "failed" || l.outcome === "gaveUp",
  );

  const samples = ROW_KEYS.map((): number[] => []);
  for (const l of played)
    for (const [i, ms] of totalsOf(l))
      if (ms >= MIN_PHASE_MS) samples[i]!.push(ms);

  const breaks = new Map<number, number>();
  for (const l of broken)
    if (l.brokeAt) {
      const i = rowIndex(l.brokeAt);
      breaks.set(i, (breaks.get(i) ?? 0) + 1);
    }
  let top: [number, number] | null = null;
  for (const [i, n] of [...breaks].sort((a, b) => a[0] - b[0]))
    if (top === null || n > top[1]) top = [i, n];

  return {
    toPlay: played.length === 0 ? null : stat(played.map((l) => l.totalMs)),
    rows: ROW_KEYS.flatMap((k, i) =>
      samples[i]!.length > 0 ? [{ ...k, ...stat(samples[i]!) }] : [],
    ),
    notPlayed: broken.length,
    finished: played.length + broken.length,
    topBreak: top === null ? null : { ...ROW_KEYS[top[0]]!, count: top[1] },
  };
}
