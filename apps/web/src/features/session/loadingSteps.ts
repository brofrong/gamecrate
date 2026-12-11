// Этапы приходят от агента (`SessionView.stage`/`installStage`), сайт их не угадывает:
// по времени только ползёт полоска внутри текущего этапа. Время, нормы и «Показать
// экран» — по серверным отметкам `SessionView.timing`.
import {
  type InstallStage,
  isEgsAppId,
  isOwnAppId,
  type SessionStage,
  type SessionState,
  type SessionTiming,
  type SessionView,
  type StageTiming,
} from "@cg/rpc";
import { formatClock } from "../../shared/lib/formatTime";
import { queueLine } from "./queueText";

export type StepStatus = "done" | "now" | "next";

export type LoadingStep = {
  readonly label: string;
  readonly status: StepStatus;
};

/** Этапы запуска до появления окна игры (`visible` — уже не этап, а конец экрана). */
type LaunchStage = Exclude<SessionStage, "visible">;

/**
 * Этапы установки, у которых доля полоски — по проценту (`installPercent`):
 * компоненты Steam — по их байтам, скачивание — по байтам игры.
 */
const percentInstallStages: ReadonlySet<InstallStage> = new Set([
  "components",
  "downloading",
]);

/**
 * Для панелей вне экрана загрузки: на `components` `installPercent` — байты компонентов
 * Steam, голый процент рядом с игрой скакал бы 80 % → 0 %, поэтому null («неизвестен»).
 */
export const gameInstallPercent = (session: SessionView): number | null =>
  session.installStage === "components" ? null : session.installPercent;

/** Этапы установки, у которых доля полоски — по времени. */
type TimedInstallStage = Exclude<InstallStage, "components" | "downloading">;

/**
 * Ориентировочные длительности этапов, мс (замеры: запуск — 20 Minutes Till Dawn,
 * установка — Peglin и Balatro). Норма, пока сервер своей не набрал (`stageNormMs`).
 */
export const STAGE_MS: {
  readonly launch: Readonly<Record<LaunchStage, number>>;
  readonly install: Readonly<Record<TimedInstallStage, number>>;
} = {
  launch: {
    computer: 10_000,
    steam: 30_000,
    login: 15_000,
    prepare: 30_000,
    loading: 15_000,
  },
  install: {
    preparing: 5_000,
    login: 45_000,
    library: 45_000,
    moving: 15_000,
    space: 15_000,
    publishing: 15_000,
  },
};

/** Потолок доли внутри этапа: полоска не доходит до следующего этапа, пока он не начался. */
const STAGE_CAP = 0.95;

/** Подписи этапов запуска по порядку (их же показывает админка в столбце «Этап»). */
export const launchSteps: ReadonlyArray<readonly [LaunchStage, string]> = [
  ["computer", "Готовим компьютер"],
  ["steam", "Запускаем Steam"],
  ["login", "Входим в аккаунт"],
  ["prepare", "Готовим игру"],
  ["loading", "Загружаем игру"],
];

/** Своя игра: Steam нет — агент шлёт только `computer`, `loading` и `visible`. */
export const ownLaunchSteps: ReadonlyArray<readonly [LaunchStage, string]> = [
  ["computer", "Готовим компьютер"],
  ["loading", "Запускаем игру"],
];

/** EGS: Steam нет, вместо него вход в Epic — агент шлёт `computer`, `prepare` и `loading`. */
export const egsLaunchSteps: ReadonlyArray<readonly [LaunchStage, string]> = [
  ["computer", "Готовим компьютер"],
  ["prepare", "Входим в Epic и готовим игру"],
  ["loading", "Запускаем игру"],
];

const launchStepsOf = (view: SessionView) =>
  isOwnAppId(view.appId)
    ? ownLaunchSteps
    : isEgsAppId(view.appId)
      ? egsLaunchSteps
      : launchSteps;

/** Подписи этапов установки по порядку (переиспользует и админка — столбец «Этап»). */
export const installSteps: ReadonlyArray<readonly [InstallStage, string]> = [
  ["preparing", "Готовим установщик"],
  ["login", "Входим в Steam"],
  ["library", "Steam готовит загрузку"],
  ["components", "Ставим компоненты Steam"],
  ["downloading", "Скачиваем игру"],
  ["moving", "Переносим игру в библиотеку"],
];

/**
 * Отрезки общей полоски: «Сервер» `[0, SERVER_END]`, «Установка» `[SERVER_END, INSTALL_END]`,
 * «Запуск» — до 1. Полоска одна на всю загрузку и после установки не отъезжает назад.
 */
const SERVER_END = 0.1;
const INSTALL_END = 0.55;

export type LoadingGroupKey = "server" | "install" | "launch";

/** Состав групп виден с первой секунды; `steps` отдаём у всех, свёрнутость — дело экрана. */
export type LoadingGroup = {
  readonly key: LoadingGroupKey;
  readonly label: string;
  readonly status: StepStatus;
  /** Только у «Сервера» (`serverDuration`); null, пока не `"done"` или нет отметки — время не выдумываем. */
  readonly duration: string | null;
  readonly steps: ReadonlyArray<LoadingStep>;
};

export type LoadingOptions = {
  /** Ждём, пока закончится прошлая сессия игрока: первый подэтап «Сервера». */
  readonly waitingPrevious?: boolean;
};

/** Подэтап группы: подпись и этап для времени (у строк очереди — null). */
type Row = { readonly label: string; readonly stage: Timed | null };

type GroupPlan = {
  readonly key: LoadingGroupKey;
  readonly label: string;
  readonly status: StepStatus;
  readonly rows: ReadonlyArray<Row>;
  readonly current: number;
  readonly fraction: (msInStage: number, nowServerMs?: number) => number;
  readonly from: number;
  readonly to: number;
};

const still = () => 0;

/**
 * `installExpected` — только подсказка: начатая без неё установка тоже появится. После
 * установки оркестратор снова ставит сессию в очередь — это первый подэтап «Запуска»,
 * а не возврат к «Серверу».
 */
function groupPlans(
  view: SessionView,
  nowServerMs?: number,
  options?: LoadingOptions,
): ReadonlyArray<GroupPlan> {
  const creep = (ms: number, stageMs: number) =>
    1 - Math.exp(-Math.max(0, ms) / stageMs);
  const isSharedStage =
    (view.installStage === "space" || view.installStage === "publishing") &&
    view.state === "installing";
  // По серверной отметке перезагрузка страницы полоску не обнуляет; без неё — время,
  // которое этап видит клиент, по `STAGE_MS`.
  const timed =
    (stage: Timed, stageMs: number) =>
    (msInStage: number, nowServerMs?: number) => {
      const isCurrentSharedStage =
        isSharedStage &&
        (stage.stage === "space" || stage.stage === "publishing");
      const timing = view.timing;
      if (timing === null || nowServerMs === undefined) {
        const fraction = creep(msInStage, stageMs);
        return isCurrentSharedStage
          ? STAGE_CAP + fraction * (1 - STAGE_CAP)
          : fraction;
      }
      const mark = markOf(timing, stage);
      if (!mark) {
        const fraction = creep(msInStage, stageMs);
        return isCurrentSharedStage
          ? STAGE_CAP + fraction * (1 - STAGE_CAP)
          : fraction;
      }
      const baseFraction = creep(
        msIn(mark, nowServerMs),
        stageNormMs(timing, stage.kind, stage.stage) ?? stageMs,
      );
      return isCurrentSharedStage
        ? STAGE_CAP + (baseFraction - STAGE_CAP)
        : baseFraction;
    };
  const queued = view.state === "queued";
  // Место в очереди приходит не сразу (снимок планировщика) — до него строка прежняя.
  const queueLabel =
    view.queue === null
      ? "Ждём свободный сервер"
      : queueLine(
          view.queue,
          nowServerMs === undefined ? new Date() : new Date(nowServerMs),
        );
  const queueRow: Row = { label: queueLabel, stage: null };

  // Сколько ждать сервер, не знаем — внутри очереди полоска стоит в начале строки.
  const server: GroupPlan = {
    key: "server",
    label: "Сервер",
    status: queued && !view.hadInstall ? "now" : "done",
    rows: options?.waitingPrevious
      ? [{ label: "Завершаем прошлую сессию…", stage: null }, queueRow]
      : [queueRow],
    current: 0,
    fraction: still,
    from: 0,
    to: SERVER_END,
  };

  const withInstall =
    view.hadInstall || view.installExpected || view.state === "installing";
  // Этап ещё не пришёл — установщик только создаётся.
  const installStage = view.installStage ?? "preparing";
  const percent = view.installPercent ?? 0;
  const installing = view.state === "installing";
  const install: GroupPlan = {
    key: "install",
    label: "Установка игры",
    status: installing ? "now" : view.hadInstall ? "done" : "next",
    rows: installSteps.map(([stage, label]) => {
      // Этапы общей библиотеки (space, publishing) показываются как последний этап moving
      const isStageLab =
        installStage === "space" || installStage === "publishing";
      const isMoveRow = stage === "moving";
      const displayLabel =
        isStageLab && isMoveRow
          ? installStage === "space"
            ? "Готовим место для игры"
            : "Сохраняем игру в библиотеку"
          : label;
      return {
        label:
          installing &&
          ((isStageLab && isMoveRow) || stage === installStage) &&
          percentInstallStages.has(installStage)
            ? `${displayLabel} · ${percent} %`
            : displayLabel,
        stage: { kind: "install", stage },
      };
    }),
    current:
      installStage === "space" || installStage === "publishing"
        ? installSteps.length - 1 // Последний этап (moving)
        : installSteps.findIndex(([key]) => key === installStage),
    fraction: percentInstallStages.has(installStage)
      ? () => percent / 100
      : timed(
          { kind: "install", stage: installStage },
          STAGE_MS.install[installStage as TimedInstallStage],
        ),
    from: SERVER_END,
    to: INSTALL_END,
  };

  const steps = launchStepsOf(view);
  const launchRows: ReadonlyArray<Row> = [
    ...(view.hadInstall ? [queueRow] : []),
    ...steps.map(([stage, label]): Row => ({
      label,
      stage: { kind: "launch", stage },
    })),
  ];
  const launchFrom = withInstall ? INSTALL_END : SERVER_END;
  const stage = view.stage ?? "computer";
  const launchBase = {
    key: "launch",
    label: "Запуск игры",
    rows: launchRows,
    from: launchFrom,
    to: 1,
  } as const;
  const launch: GroupPlan =
    installing || (queued && !view.hadInstall)
      ? { ...launchBase, status: "next", current: 0, fraction: still }
      : queued
        ? { ...launchBase, status: "now", current: 0, fraction: still }
        : stage === "visible"
          ? {
              ...launchBase,
              status: "done",
              current: launchRows.length,
              fraction: still,
            }
          : {
              ...launchBase,
              status: "now",
              current:
                (view.hadInstall ? 1 : 0) +
                steps.findIndex(([key]) => key === stage),
              fraction: timed(
                { kind: "launch", stage },
                STAGE_MS.launch[stage],
              ),
            };

  return withInstall ? [server, install, launch] : [server, launch];
}

const rowStatus = (group: GroupPlan, i: number): StepStatus =>
  group.status !== "now"
    ? group.status
    : i < group.current
      ? "done"
      : i === group.current
        ? "now"
        : "next";

/** Этап без отметки (агент пропустил или ещё не пришёл) и строки очереди — без времени. */
function stepOf(
  view: SessionView,
  { label, stage }: Row,
  status: StepStatus,
  nowServerMs?: number,
): LoadingStep {
  const timing = view.timing;
  if (timing === null || nowServerMs === undefined || !stage) {
    return { label, status };
  }
  const mark = markOf(timing, stage);
  if (status === "done") {
    return mark?.endedAt
      ? {
          label: `${label} · ${formatElapsed(Date.parse(mark.endedAt) - Date.parse(mark.startedAt))}`,
          status,
        }
      : { label, status };
  }
  if (status === "next") return { label, status };
  const norm = stageNormMs(timing, stage.kind, stage.stage);
  const parts = [
    label,
    ...(norm === null ? [] : [`обычно ${formatNorm(norm)}`]),
    ...(mark ? [formatElapsed(msIn(mark, nowServerMs))] : []),
  ];
  return { label: parts.join(" · "), status };
}

/**
 * От создания сессии до начала следующей группы. Без установки — до первой отметки запуска:
 * она живёт весь экран (api чистит `timing.launch` только фильтром `visible`). Отметки
 * установки api отдаёт только в `installing`, так что после установки граница пропадает —
 * время не показываем, а не выдумываем. Поэтому же у «Установки» и «Запуска» (он не доживает
 * до «сделано») времени нет.
 */
function serverDuration(view: SessionView, status: StepStatus): string | null {
  if (status !== "done") return null;
  const timing = view.timing;
  if (timing === null) return null;
  const withInstall =
    view.hadInstall || view.installExpected || view.state === "installing";
  const end = withInstall ? timing.install[0] : timing.launch[0];
  if (end === undefined) return null;
  return formatElapsed(Date.parse(end.startedAt) - Date.parse(view.createdAt));
}

export function loadingGroups(
  view: SessionView,
  nowServerMs?: number,
  options?: LoadingOptions,
): ReadonlyArray<LoadingGroup> {
  return groupPlans(view, nowServerMs, options).map((group) => ({
    key: group.key,
    label: group.label,
    status: group.status,
    duration:
      group.key === "server" ? serverDuration(view, group.status) : null,
    steps: group.rows.map((row, i) =>
      stepOf(view, row, rowStatus(group, i), nowServerMs),
    ),
  }));
}

/** Норма — `launchNormMs`, без неё — сумма норм этапов; у установки нормы нет. */
export function loadingTotal(
  view: SessionView,
  nowServerMs: number,
): string | null {
  const timing = view.timing;
  if (timing === null || view.state === "queued") return null;
  if (view.state === "installing") {
    const first = timing.install[0];
    return first
      ? `Установка идёт ${formatElapsed(nowServerMs - Date.parse(first.startedAt))}`
      : null;
  }
  const first = timing.launch[0];
  if (!first) return null;
  const norm =
    timing.launchNormMs ??
    launchStepsOf(view).reduce(
      (sum, [stage]) => sum + (stageNormMs(timing, "launch", stage) ?? 0),
      0,
    );
  return `Запуск идёт ${formatElapsed(nowServerMs - Date.parse(first.startedAt))} · обычно ${formatNorm(norm)}`;
}

/** Этап запуска или установки (у них есть общий `login`, но нормы у каждого свои). */
type Timed =
  | { readonly kind: "launch"; readonly stage: LaunchStage }
  | { readonly kind: "install"; readonly stage: InstallStage };

/** Отметка этапа в `timing` (последняя, если этап отмечен не раз). */
const markOf = (
  timing: SessionTiming,
  { kind, stage }: Timed,
): StageTiming | undefined =>
  timing[kind].findLast((mark) => mark.stage === stage);

const msIn = (mark: StageTiming, nowServerMs: number) =>
  (mark.endedAt === null ? nowServerMs : Date.parse(mark.endedAt)) -
  Date.parse(mark.startedAt);

/**
 * Норма этапа, мс: с сервера (`normMs`), иначе ориентировочная `STAGE_MS`; у
 * компонентов и скачивания нормы нет (там процент) — null.
 */
export function stageNormMs(
  timing: SessionTiming,
  kind: "launch" | "install",
  stage: LaunchStage | InstallStage,
): number | null {
  const server = timing[kind].findLast((mark) => mark.stage === stage)?.normMs;
  if (server !== null && server !== undefined) return server;
  if (kind === "launch") {
    return STAGE_MS.launch[stage as LaunchStage] ?? null;
  }
  return percentInstallStages.has(stage as InstallStage)
    ? null
    : (STAGE_MS.install[stage as TimedInstallStage] ?? null);
}

/** Норма: «~30 с» до минуты, дальше «~1:40»; округление до 5 с, не меньше 5 с. */
export function formatNorm(ms: number): string {
  const seconds = Math.max(5, Math.round(ms / 5_000) * 5);
  return seconds < 60 ? `~${seconds} с` : `~${formatClock(seconds)}`;
}

export function formatElapsed(ms: number): string {
  return formatClock(Math.max(0, ms) / 1000);
}

/** Сколько норм текущего этапа нужно пройти, чтобы предложить «Показать экран». */
const REVEAL_FACTOR = 2;

export function stageOverdue(view: SessionView, nowServerMs: number): boolean {
  const timing = view.timing;
  const stage = view.stage;
  if (timing === null || stage === null || stage === "visible") return false;
  const mark = markOf(timing, { kind: "launch", stage });
  const norm = stageNormMs(timing, "launch", stage);
  return (
    mark !== undefined &&
    mark.endedAt === null &&
    norm !== null &&
    msIn(mark, nowServerMs) > REVEAL_FACTOR * norm
  );
}

/**
 * «Залипание» держит `Player`. На `login` — сразу: там окно входа Steam с QR. Без
 * `timing` или отметки мерить нечем — тоже сразу: игрок не должен застрять без выхода
 * к окну на сервере.
 */
export function revealDue(view: SessionView, nowServerMs: number): boolean {
  if (!view.streamReady) return false;
  if (view.steamDialog !== null) return true;
  if (view.stage === "login") return true;
  const timing = view.timing;
  if (timing === null || view.stage === null || view.stage === "visible") {
    return true;
  }
  if (!markOf(timing, { kind: "launch", stage: view.stage })) return true;
  return stageOverdue(view, nowServerMs);
}

/** Отрезок текущей группы делится между подэтапами поровну. */
export function loadingProgress(
  view: SessionView,
  msInStage: number,
  nowServerMs?: number,
  options?: LoadingOptions,
): number {
  const group = groupPlans(view, nowServerMs, options).find(
    (g) => g.status === "now",
  );
  if (!group) return 1;
  const share = (group.to - group.from) / group.rows.length;
  const inStage = Math.min(
    STAGE_CAP,
    Math.max(0, group.fraction(msInStage, nowServerMs)),
  );
  return group.from + share * (group.current + inStage);
}

/** Состояния, где трансляции ещё нет вовсе: экран загрузки — единственное, что показать. */
const noStream: ReadonlySet<SessionState> = new Set(["queued", "installing"]);

/** Этапы, когда процесс игры уже есть, а окна ещё нет: экран загрузки и в `playing`. */
const gameStarting: ReadonlySet<SessionStage> = new Set(["prepare", "loading"]);

/**
 * `stage === null` (агент без этапов) — сразу трансляция. Этап раньше `prepare` в
 * `playing` значит, что источник этапов сломан (в образе нет скрипта), — тоже трансляция.
 */
export function showsLoading(view: SessionView, revealed: boolean): boolean {
  if (noStream.has(view.state)) return true;
  if (revealed) return false;
  if (view.state === "starting") return true;
  return (
    view.state === "playing" &&
    view.stage !== null &&
    gameStarting.has(view.stage)
  );
}
