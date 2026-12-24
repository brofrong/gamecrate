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
import { CLOUD_BOOT_MS, queueLine } from "./queueText";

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
    // Копия игры в сетевое хранилище — минуты.
    publishing: 120_000,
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

/** Подписи этапов установки из Steam по порядку. */
const steamInstallSteps: ReadonlyArray<readonly [InstallStage, string]> = [
  ["preparing", "Готовим установщик"],
  ["login", "Входим в Steam"],
  ["library", "Steam готовит загрузку"],
  ["components", "Ставим компоненты Steam"],
  ["downloading", "Скачиваем игру"],
  ["moving", "Переносим игру в библиотеку"],
];

/** EGS: Legendary сразу после входа качает игру — `library` и `components` агент не шлёт. */
const egsInstallSteps: ReadonlyArray<readonly [InstallStage, string]> = [
  ["preparing", "Готовим установщик"],
  ["login", "Входим в Epic Games"],
  ["downloading", "Скачиваем игру"],
  ["moving", "Переносим игру в библиотеку"],
];

/** Этапы установки игры (их же показывает админка). Своих игр тут нет: они уже на сервере. */
export const installStepsOf = (appId: number) =>
  isEgsAppId(appId) ? egsInstallSteps : steamInstallSteps;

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
      // Оба этапа хранилища — в одной последней строке: доля с нуля на смене `space` →
      // `publishing` увела бы полоску назад, поэтому она сразу на потолке.
      if (
        isSharedStage &&
        (stage.stage === "space" || stage.stage === "publishing")
      )
        return STAGE_CAP;
      const timing = view.timing;
      const mark =
        timing === null || nowServerMs === undefined
          ? undefined
          : markOf(timing, stage);
      if (timing === null || nowServerMs === undefined || !mark)
        return creep(msInStage, stageMs);
      return creep(
        msIn(mark, nowServerMs),
        stageNormMs(timing, stage.kind, stage.stage) ?? stageMs,
      );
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
  const installSteps = installStepsOf(view.appId);
  const percent = view.installPercent ?? 0;
  const installing = view.state === "installing";
  const install: GroupPlan = {
    key: "install",
    label: "Установка игры",
    status: installing ? "now" : view.hadInstall ? "done" : "next",
    rows: installSteps.map(([stage, label]) => {
      const isMoveRow = stage === "moving";
      const displayLabel =
        isSharedStage && isMoveRow
          ? installStage === "space"
            ? "Готовим место для игры"
            : "Сохраняем игру в библиотеку"
          : label;
      const rowStage = isSharedStage && isMoveRow ? installStage : stage;
      return {
        label:
          installing &&
          ((isSharedStage && isMoveRow) || stage === installStage) &&
          percentInstallStages.has(installStage)
            ? `${displayLabel} · ${percent} %`
            : displayLabel,
        stage: { kind: "install", stage: rowStage },
      };
    }),
    current: isSharedStage
      ? installSteps.length - 1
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

/** Крупная строка «До игры …» и мелкая «вы ждёте m:ss» под названием игры. */
export type WaitSummary = { readonly left: string; readonly waited: string };

/** Остаток части пути, мс; иначе — не знаем или оркестратор оценил очередь больше часа. */
type Part = number | "unknown" | "overHour";

/** Когда экран увидел текущий процент скачивания (часы сервера). */
export type DownloadSample = {
  readonly percent: number;
  readonly atServerMs: number;
};

/** Скачивание моложе этого или ниже 1 % — скорость ещё случайна. */
const MIN_DOWNLOAD_SAMPLE_MS = 10_000;

function queuePart(view: SessionView, nowServerMs: number): Part {
  if (view.state !== "queued") return 0;
  const queue = view.queue;
  if (queue === null) return "unknown";
  if (queue.cloudStartingSince !== null) {
    return Math.max(
      0,
      CLOUD_BOOT_MS - (nowServerMs - Date.parse(queue.cloudStartingSince)),
    );
  }
  if (queue.etaMinutes === null) return "unknown";
  return queue.etaMinutes > 60 ? "overHour" : queue.etaMinutes * 60_000;
}

/**
 * Пока скачивание не началось, его длительность не угадать — вся установка неизвестна.
 * Начало `downloading` считаем нулём процента: докачку после обрыва оценка видит быстрее.
 * api округляет процент вниз: считать скорость на каждом тике — оценка растёт, пока процент
 * стоит, и прыгает на смене. Поэтому скорость — на момент смены (`sample`), дальше только
 * отсчёт; без снимка — середина целого процента.
 */
function installPart(
  view: SessionView,
  timing: SessionTiming,
  nowServerMs: number,
  sample: DownloadSample | undefined,
): Part {
  if (view.state === "queued") {
    return view.installExpected && !view.hadInstall ? "unknown" : 0;
  }
  if (view.state !== "installing") return 0;
  const stage = view.installStage;
  const rest = (s: TimedInstallStage) => {
    const norm = stageNormMs(timing, "install", s) ?? 0;
    const mark = markOf(timing, { kind: "install", stage: s });
    return Math.max(0, norm - (mark ? msIn(mark, nowServerMs) : 0));
  };
  const moving = stageNormMs(timing, "install", "moving") ?? 0;
  switch (stage) {
    case "downloading": {
      const mark = markOf(timing, { kind: "install", stage });
      const percent = view.installPercent ?? 0;
      if (!mark || percent < 1) return "unknown";
      const elapsed = msIn(mark, nowServerMs);
      if (elapsed < MIN_DOWNLOAD_SAMPLE_MS) return "unknown";
      const startMs = Date.parse(mark.startedAt);
      const download =
        sample?.percent === percent && sample.atServerMs > startMs
          ? Math.max(
              0,
              ((sample.atServerMs - startMs) * (100 - percent)) / percent -
                (nowServerMs - sample.atServerMs),
            )
          : (elapsed * (100 - percent)) / (percent + 0.5);
      return download + moving;
    }
    // Агент всегда шлёт `space`, затем `publishing`.
    case "space":
      return rest(stage) + (stageNormMs(timing, "install", "publishing") ?? 0);
    case "moving":
    case "publishing":
      return rest(stage);
    default:
      return "unknown";
  }
}

/** Норма — `launchNormMs`, без неё — сумма норм этапов; до начала запуска — целиком. */
function launchPart(
  view: SessionView,
  timing: SessionTiming,
  nowServerMs: number,
): Part {
  const norm =
    timing.launchNormMs ??
    launchStepsOf(view).reduce(
      (sum, [stage]) => sum + (stageNormMs(timing, "launch", stage) ?? 0),
      0,
    );
  const first = timing.launch[0];
  if (view.state === "queued" || view.state === "installing" || !first) {
    return norm;
  }
  return Math.max(0, norm - (nowServerMs - Date.parse(first.startedAt)));
}

/** Остаток до игры без вводных слов: «≈ 2 мин», «почти готово»; `null` — пока не оценить. */
export function waitLeft(
  view: SessionView,
  nowServerMs: number,
  downloadSample?: DownloadSample,
): string | null {
  const timing = view.timing;
  if (timing === null) return null;
  const parts = [
    queuePart(view, nowServerMs),
    installPart(view, timing, nowServerMs, downloadSample),
    launchPart(view, timing, nowServerMs),
  ];
  // «Больше часа» важнее «считаем…»: это уже нижняя граница.
  if (parts.includes("overHour")) return "больше часа";
  if (parts.includes("unknown")) return null;
  const ms = parts.reduce<number>((sum, part) => sum + (part as number), 0);
  if (ms <= 0) return "почти готово";
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  return minutes > 60 ? "больше часа" : `≈ ${minutes} мин`;
}

/** «Скачиваем игру · 63 %» — подэтап, который идёт сейчас, без норм и времени. */
export function currentStepLabel(view: SessionView): string | null {
  const group = groupPlans(view).find((g) => g.status === "now");
  return group?.rows[group.current]?.label ?? null;
}

/**
 * Без `timing` только синтетический вид `/launch`, у него нет `createdAt` — блока нет.
 */
export function waitSummary(
  view: SessionView,
  nowServerMs: number,
  downloadSample?: DownloadSample,
): WaitSummary | null {
  const timing = view.timing;
  if (timing === null) return null;
  const left = waitLeft(view, nowServerMs, downloadSample);
  return {
    left: left?.startsWith("≈")
      ? `До игры ${left}`
      : `До игры: ${left ?? "считаем…"}`,
    waited: `вы ждёте ${formatElapsed(nowServerMs - Date.parse(view.createdAt))}`,
  };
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
