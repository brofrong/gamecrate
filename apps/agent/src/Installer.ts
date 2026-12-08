// Installer (роль gamestore): установка игры в общую библиотеку без участия
// пользователя. Контейнер образа сессии в режиме установки (`CG_MODE=install`:
// `steam -silent` без запуска игры) с профилем пользователя и overlay-слоями
// поверх клиента Steam и библиотеки; в `steamapps` до старта кладётся заготовка
// манифеста со `StateFlags 1026` — Steam сам ставит игру (и её зависимости) в
// upper. Прогресс — из манифеста (`exec cat`, агент не читает upper
// смонтированного overlay изнутри контейнера), для плавности — ещё и размер
// каталога `downloading` upper-слоя (его агент читает прямо на хосте, не через
// exec). Готово → профиль сохраняется, контейнер и тома удаляются, новые
// приложения переносятся `rename` из upper в библиотеку. Одна установка за раз.
// Он же удаляет игры из библиотеки (`DeleteGame`, `GameRemoval.ts`): установка
// и удаление одной игры не идут одновременно.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import {
  lstat as lstatAsync,
  readdir as readdirAsync,
  rm as rmAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type AgentCommand,
  type AgentReport,
  type EgsInstall,
  epicInstallLoginReason,
  type ProfileRef,
  type SteamLoginSeed,
  steamLoginRequiredReason,
} from "@cg/rpc";
import {
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Redacted,
  Result,
  Scope,
  Semaphore,
} from "effect";
import { AgentConfig, type AgentConfigValues } from "./config";
import {
  type ContainerSpec,
  DockerClient,
  type DockerError,
  isGone,
} from "./DockerClient";
import { FreeSpace, hasFreeSpace } from "./DiskSpace";
import {
  EGS_APP_FILE,
  EGS_STALL_AFTER,
  EGS_STALL_KILL_CMD,
  egsGameDir,
  egsGamesDir,
  egsInstallContainerName,
  egsInstallSpec,
  egsScratchDir,
  findEgsGame,
  parseLegendaryLine,
  putExchangeCode,
} from "./egs/EgsGames";
import {
  emptyTrash,
  MANIFEST_FILE,
  moveToTrash,
  planEgsRemoval,
  planRemoval,
  removalError,
  TRASH_DIR,
  TrashMoveError,
} from "./GameRemoval";
import { isValidId } from "./ids";
import { startTails, STEAM_LOG_FILES, type TailHandle } from "./logs/tails";
import {
  cleanup,
  holdName,
  holdVolumes,
  INSTALL_CLIENT_DIR,
  installLayers,
  mountsFor,
  type Overlays,
  prepare,
  removeScratch,
  removeVolumes,
  STEAMAPPS_DIR,
} from "./Overlay";
import { PrefixTemplates, TEMPLATE_INSTALL_WAIT } from "./PrefixTemplate";
import { singleFileTar } from "./profile/codec";
import { restoreProfile, saveProfile } from "./profile/HomeProfile";
import type { ProfileCommitter } from "./profile/ProfileCommitter";
import type { ProfileStore } from "./profile/ProfileStore";
import {
  desktopSpec,
  STOP_TIMEOUT_SEC,
  sessionPassword,
  USER_LABEL,
} from "./SessionSupervisor";
import {
  awaitSteamLogon,
  CONNECTION_LOG,
  connectionLogTail,
} from "./steam/connectionLog";
import { clearSteamLogin, seedSteamLogin } from "./steam/seedContainer";
import { isInstallDir, parseAppManifest } from "./steam/vdf";

/** Метка контейнеров и томов установки: `cg.install=<jobId>`. */
export const INSTALL_LABEL = "cg.install";
export const INSTALL_POLL = Duration.seconds(2);
/**
 * Манифест не менялся столько (байты загрузки и распаковки, `StateFlags`) —
 * загрузка считается остановившейся.
 */
export const STALL_TIMEOUT = Duration.minutes(10);
/** Как часто `watch` пишет в лог «Install progress» ходом загрузки. */
export const INSTALL_PROGRESS_LOG_EVERY = Duration.minutes(1);

/** Причины `InstallFailed` (их видит пользователь). */
export const installReasons = {
  busy: "Установщик занят",
  stalled: "Загрузка остановилась",
  cancelled: "Установка отменена",
  dockerStart: "Не удалось запустить установщик",
  profileRestore: "Не удалось загрузить профиль пользователя",
  /** Профиля нет: Steam без входа ждал бы невидимый QR (оркестратор покажет как есть). */
  steamLogin: steamLoginRequiredReason,
  containerGone: "Установщик неожиданно остановился",
  stop: "Не удалось остановить установщик",
  promote: "Не удалось перенести игру в библиотеку",
  invalidCommand: "Некорректная команда установки",
  noSpace: "На сервере закончилось место",
  notGamestore: "Этот сервер не устанавливает игры",
  unexpected: "Внутренняя ошибка установщика",
  /** Legendary завершился без `CG-EGS-DONE`/`CG-EGS-LOGIN-FAILED` (см. `cg-egs-install`). */
  egsFailed: "Не удалось установить игру Epic Games",
  /** `update`, но каталога игры нет — иначе бинд создал бы его Docker, от root. */
  egsGameMissing: "Игра для обновления не найдена",
} as const;

/** Причины `GameDeleteFailed` (их видит администратор); иначе — текст ошибки. */
export const deleteReasons = {
  notGamestore: "Нет роли gamestore",
  installing: "Игра сейчас устанавливается",
  running: "Игра запущена",
  /** Идёт `PrefixTemplates.ensure`: удалять шаблон, в который пишет Proton, нельзя. */
  templateBuilding: "Собирается шаблон префикса",
  invalidCommand: "Некорректная команда удаления",
} as const;

export const installContainerName = (jobId: string) => `cg-install-${jobId}`;

const manifestName = (appId: number) => `appmanifest_${appId}.acf`;
/** Манифест игры в контейнере установщика. */
export const manifestPath = (appId: number) =>
  `${STEAMAPPS_DIR}/${manifestName(appId)}`;

/**
 * Каталог частично скачанных файлов целевого приложения в upper apps-слоя
 * (внутри `steamapps`, рядом с `common`): `<apps upper>/downloading/<appId>`.
 * Второй, более плавный источник процента вместе с манифестом (спека §4.3);
 * проверка на настоящей установке — Task 7. Отключить — убрать единственный
 * вызов `downloadingBytes` в `watch`.
 */
const downloadingDir = (job: Job) =>
  join(job.overlays.apps.upper, "downloading", String(job.appId));

/**
 * Сколько места занимают обычные файлы под `dir` рекурсивно — выделенные
 * блоки (`blocks * 512`), а не `size`: Steam может заранее растянуть или
 * создать разреженными файлы на весь размер, и процент прыгнул бы к 100 %.
 * Агент читает upper хоста напрямую, overlay тут ни при чём; асинхронно — та
 * же ФС, что у библиотеки, и тот же процесс может держать живые сессии (роли
 * worker+gamestore), опрос не должен блокировать его event loop. Ссылки не
 * разыменовываются (`lstat`). Каталога нет или запись не читается (гонка с
 * Steam, права) — пропускается, сбоя наружу нет.
 */
export const downloadingBytes = (dir: string): Effect.Effect<number> =>
  Effect.promise(async () => {
    const walk = async (path: string): Promise<number> => {
      let entries;
      try {
        entries = await readdirAsync(path, { withFileTypes: true });
      } catch {
        return 0;
      }
      let total = 0;
      for (const entry of entries) {
        const full = join(path, entry.name);
        if (entry.isDirectory()) total += await walk(full);
        else if (entry.isFile()) {
          try {
            total += (await lstatAsync(full)).blocks * 512;
          } catch {
            // гонка со Steam/права — пропускаем, не валим установку
          }
        }
      }
      return total;
    };
    return walk(dir);
  });

export type DownloadingBytesShape = (dir: string) => Effect.Effect<number>;

/**
 * Как измерять `downloadingDir` — по умолчанию настоящий асинхронный обход
 * (`downloadingBytes`). Как и `FreeSpace` в `DiskSpace.ts`: тесты подменяют
 * синхронным фейком — настоящий промис внутри цикла опроса, driven
 * `TestClock`, рвёт цепочку, которой `TestClock.adjust` сам продвигает подряд
 * идущие `Effect.sleep`, и гоняется с реальным event loop не детерминированно.
 */
export const DownloadingBytes = Context.Reference<DownloadingBytesShape>(
  "@cg/agent/DownloadingBytes",
  { defaultValue: () => downloadingBytes },
);

/**
 * Заготовка манифеста: «нужно обновление, обновление начато» (`StateFlags 1026`)
 * — Steam при старте ставит игру в очередь загрузки. `installdir` Steam
 * перезапишет настоящим; `<appId>` — чтобы не зависеть от названия.
 */
export const stubManifest = (appId: number) =>
  [
    '"AppState"',
    "{",
    `\t"appid"\t\t"${appId}"`,
    '\t"Universe"\t\t"1"',
    `\t"installdir"\t\t"${appId}"`,
    '\t"StateFlags"\t\t"1026"',
    "}",
    "",
  ].join("\n");

/** Разбор манифеста перенесён в `steam/vdf.ts` (его читает и `PrefixTemplate`). */
export { parseAppManifest };

/** Неотрицательное целое из поля манифеста (байты); иначе `undefined`. */
const count = (value: string | undefined) =>
  value !== undefined && /^\d{1,15}$/.test(value) ? Number(value) : undefined;

/**
 * Ход общих компонентов (Steam Linux Runtime, Proton…) по выводу `grep -H`
 * манифестов (`readActivity`): компонент — любой манифест, кроме цели, который
 * в этой задаче хоть раз был в работе (`StateFlags` не 4 и есть байты загрузки
 * или распаковки); `seen` накапливает их между опросами, чтобы вставший
 * компонент оставался в сумме (иначе процент проваливался бы в ноль). Байты —
 * загрузка и распаковка вместе: у рантаймов распаковка дольше загрузки.
 * Компонентов в работе ещё не было — `undefined`.
 */
export const componentProgress = (
  activity: string,
  targetAppId: number,
  seen: Set<number>,
): { readonly bytesDone: number; readonly bytesTotal: number } | undefined => {
  const manifests = new Map<number, Record<string, string>>();
  for (const line of activity.split("\n")) {
    const match = /appmanifest_(\d+)\.acf:\s*"(\w+)"\s+"([^"]*)"/.exec(line);
    if (match === null) continue;
    const appId = Number(match[1]);
    if (appId === targetAppId) continue;
    const fields = manifests.get(appId) ?? {};
    fields[match[2] as string] = match[3] as string;
    manifests.set(appId, fields);
  }
  const bytesOf = (fields: Record<string, string>) => ({
    done:
      (count(fields.BytesDownloaded) ?? 0) + (count(fields.BytesStaged) ?? 0),
    total:
      (count(fields.BytesToDownload) ?? 0) + (count(fields.BytesToStage) ?? 0),
  });
  for (const [appId, fields] of manifests)
    if (fields.StateFlags !== "4" && bytesOf(fields).total > 0) seen.add(appId);
  let bytesDone = 0;
  let bytesTotal = 0;
  for (const appId of seen) {
    const fields = manifests.get(appId);
    if (fields === undefined) continue;
    const { done, total } = bytesOf(fields);
    bytesDone += Math.min(done, total);
    bytesTotal += total;
  }
  return seen.size === 0 || bytesTotal === 0
    ? undefined
    : { bytesDone, bytesTotal };
};

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** Ошибка `Effect.try` из-за отсутствующего каталога (`ENOENT`). */
const isMissing = (error: unknown) => {
  const cause = (error as { cause?: unknown } | undefined)?.cause ?? error;
  return (cause as { code?: unknown } | undefined)?.code === "ENOENT";
};

export interface Promotion {
  readonly appId: number;
  readonly dir: { readonly from: string; readonly to: string };
  readonly manifest: { readonly from: string; readonly to: string };
}

export interface PromotionPlan {
  /** Новые приложения: каталог и манифест из upper в библиотеку. */
  readonly moves: ReadonlyArray<Promotion>;
  /** Приложения, чей манифест уже в библиотеке: не трогаются. */
  readonly existing: ReadonlyArray<number>;
}

/**
 * Что перенести из upper apps-слоя (`upper`, overlay уже размонтирован) в
 * библиотеку (`lower`): каждый обычный файл `appmanifest_<id>.acf` со
 * `StateFlags 4` и тем же `appid`, которого нет в библиотеке, вместе с обычным
 * каталогом `common/<installdir>`, которого в библиотеке тоже нет. Всё прочее
 * (`compatdata`, `workshop`, `shadercache`, `Steam Controller Configs`,
 * обновления игр библиотеки, ссылки, whiteout-устройства) не переносится.
 */
export const planPromotion = (upper: string, lower: string): PromotionPlan => {
  const moves: Array<Promotion> = [];
  const existing: Array<number> = [];
  const dirs = new Set<string>();
  const entries = readdirSync(upper, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const match = MANIFEST_FILE.exec(entry.name);
    if (match === null) continue;
    const appId = Number(match[1]);
    if (lstat(join(lower, entry.name)) !== undefined) {
      existing.push(appId);
      continue;
    }
    if (!entry.isFile()) continue;
    const fields = parseAppManifest(
      readFileSync(join(upper, entry.name), "utf8"),
    );
    if (
      fields === undefined ||
      fields.appid !== match[1] ||
      fields.StateFlags !== "4"
    )
      continue;
    const installDir = fields.installdir;
    if (!isInstallDir(installDir) || dirs.has(installDir)) continue;
    const from = join(upper, "common", installDir);
    const to = join(lower, "common", installDir);
    if (lstat(from)?.isDirectory() !== true || lstat(to) !== undefined)
      continue;
    dirs.add(installDir);
    moves.push({
      appId,
      dir: { from, to },
      manifest: {
        from: join(upper, entry.name),
        to: join(lower, entry.name),
      },
    });
  }
  return { moves, existing };
};

/**
 * Перенос `rename` (upper и библиотека на одной ФС): каталог раньше манифеста —
 * Steam не увидит в библиотеке «установленную» игру без файлов.
 */
export const applyPromotion = (plan: PromotionPlan, lower: string) => {
  if (plan.moves.length > 0)
    mkdirSync(join(lower, "common"), { recursive: true });
  for (const move of plan.moves) {
    renameSync(move.dir.from, move.dir.to);
    renameSync(move.manifest.from, move.manifest.to);
  }
};

type InstallGame = Extract<AgentCommand, { _tag: "InstallGame" }>;

/**
 * Контейнер установщика: как у сессии (графическая сессия нужна клиенту Steam),
 * но без UDP-порта и без запуска игры; слои — `installLayers`.
 */
export const installSpec = (
  config: AgentConfigValues,
  command: Pick<InstallGame, "jobId" | "appId" | "userId">,
  password: string,
): ContainerSpec =>
  desktopSpec(config, {
    name: installContainerName(command.jobId),
    env: { CG_MODE: "install", PASSWD: password },
    labels: {
      [INSTALL_LABEL]: command.jobId,
      "cg.app": String(command.appId),
      [USER_LABEL]: command.userId,
    },
    udpPorts: [],
    mounts: mountsFor(installLayers(config, command.jobId)),
  });

export interface InstallerShape {
  /** `InstallGame`; возвращается сразу, установка идёт в фоне. */
  readonly install: (command: InstallGame) => Effect.Effect<void>;
  /** `CancelInstall`: контейнер и scratch удаляются, `InstallFailed`. */
  readonly cancel: (jobId: string) => Effect.Effect<void>;
  /**
   * `DeleteGame`; возвращается сразу, удаление идёт в фоне (по одному за раз):
   * манифест и каталоги игры — в корзину, корзина — очистить; итог —
   * `GameDeleted` (Steam игру больше не видит, в том числе если её и не было)
   * или `GameDeleteFailed` (игра на месте: идёт её установка или перенос в
   * корзину сорвался и откатился).
   */
  readonly deleteGame: (appId: number) => Effect.Effect<void>;
  /** Идущие установки для `agent.connect.installs` (не больше одной). */
  readonly running: () => ReadonlyArray<string>;
  /** Отчёты установок в порядке возникновения. */
  readonly reports: Queue.Queue<AgentReport>;
}

/** Установку нельзя продолжать: убрать контейнер и scratch, `InstallFailed`. */
class Abort extends Data.TaggedError("InstallAbort")<{
  readonly reason: string;
  readonly cause?: unknown;
}> {}

interface Job {
  readonly jobId: string;
  readonly appId: number;
  readonly userId: string;
  readonly profile: ProfileRef | null;
  /** Вход для посева (спека §5.3); `null` — оркестратор его не завёл. */
  readonly steamLogin: SteamLoginSeed | null;
  /** Сколько ждать признак входа после старта клиента (спека §5.4). */
  readonly steamLoginTimeoutSeconds: number;
  /**
   * Момент сброса входа Steam админом (`steamLoginResetAt` команды);
   * `undefined` — сброса не было, агент его дом не трогает.
   */
  readonly steamLoginResetAt: string | undefined;
  readonly name: string;
  readonly overlays: Overlays;
  /** Пришёл `CancelInstall`. */
  readonly cancelRequested: Deferred.Deferred<void>;
  /** `finishing` — игра скачана: отмена больше не принимается. */
  phase: "downloading" | "finishing";
  /** Вход §4 вписан в этот запуск (для `ProfileCommit.steamLoginSeeded` и предупреждения). */
  seeded: boolean;
  /** Метка вписанного входа (`SteamLoginSeed.putAt`, для `ProfileCommit.steamLoginPutAt`). */
  seedPutAt: string | undefined;
  /**
   * Момент сброса входа Steam, эхом которого агент стёр вход перед стартом
   * (для `ProfileCommit.steamLoginResetAt`); `undefined` — стирания в этом
   * запуске не было.
   */
  loginResetAt: string | undefined;
  /** Хвосты журналов Steam контейнера (Task 6); `undefined` — ещё не начаты. */
  tails: TailHandle | undefined;
  /**
   * Свой скоуп на эту установку (не общий сервисный `scope`): форкнутые в
   * нём fiber хвостов (`startTails`) закрываются вместе с установкой на
   * любом исходе — успех, ошибка, отмена, завершение агента, — а не только
   * когда сервис `Installer` целиком останавливается (ревью Task 6,
   * Issue #2).
   */
  readonly scope: Scope.Closeable;
}

/**
 * Установка EGS-игры (Legendary, `job.egs` — Task 1/3): отдельная, более
 * простая ветка — без слоёв Steam, без профиля/посева входа (Legendary сам
 * хранит свои настройки в `.cg-egs` игры, Task 3), без overlay (простой
 * bind-монт каталога под `/install`).
 */
interface EgsJob {
  readonly jobId: string;
  readonly appId: number;
  readonly appName: string;
  /** Одноразовый код входа Legendary (секрет — распаковывается только при `putArchive`). */
  readonly exchangeCode: Redacted.Redacted<string>;
  readonly update: boolean;
  readonly name: string;
  /** Пришёл `CancelInstall`. */
  readonly cancelRequested: Deferred.Deferred<void>;
  /** `finishing` — игра скачана: отмена больше не принимается. */
  phase: "downloading" | "finishing";
}

type Services = AgentConfig | DockerClient | ProfileStore | ProfileCommitter;

const make = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const docker = yield* DockerClient;
  const freeSpace = yield* FreeSpace;
  const measureDownloading = yield* DownloadingBytes;
  const templates = yield* PrefixTemplates;
  const scope = yield* Effect.scope;
  const services = yield* Effect.context<Services>();
  const withServices = <A, E>(effect: Effect.Effect<A, E, Services>) =>
    Effect.provideContext(effect, services);
  const reports = yield* Queue.unbounded<AgentReport>();
  const emit = (report: AgentReport) =>
    Queue.offer(reports, report).pipe(Effect.asVoid);
  const failed = (jobId: string, reason: string) =>
    emit({ _tag: "InstallFailed", jobId, reason });
  let current: Job | EgsJob | undefined;

  /** Слои убрать; не вышло — только лог (при старте агента уберутся). */
  const cleanupLogged = (overlays: Overlays) =>
    cleanup(overlays).pipe(
      withServices,
      Effect.catchTag("OverlayError", (error) =>
        Effect.logWarning("Removing install layers failed", {
          jobId: overlays.id,
          operation: error.operation,
          error: error.message,
        }),
      ),
    );

  /** Поля манифеста цели; файла нет или он не читается — `undefined`. */
  const readManifest = (job: Job) =>
    docker.exec(job.name, ["cat", manifestPath(job.appId)]).pipe(
      Effect.map(({ exitCode, stdout }) =>
        exitCode === 0 ? parseAppManifest(stdout) : undefined,
      ),
      Effect.catchIf(isGone, (cause) =>
        Effect.fail(new Abort({ reason: installReasons.containerGone, cause })),
      ),
      Effect.catchTag("DockerError", (error: DockerError) =>
        Effect.logWarning("Reading the app manifest failed", {
          jobId: job.jobId,
          error: error.message,
        }).pipe(Effect.as(undefined)),
      ),
    );

  /**
   * Строки байтов и состояния всех `appmanifest_*.acf` в `steamapps` одним
   * exec: Steam перед целью качает зависимости (Proton, Steam Linux Runtime) в
   * их собственные манифесты. Не прочиталось — `undefined` (хода нет).
   */
  const readActivity = (job: Job) =>
    docker
      .exec(job.name, [
        "sh",
        "-c",
        `grep -sHE '"(StateFlags|BytesDownloaded|BytesToDownload|BytesStaged|BytesToStage)"' ${STEAMAPPS_DIR}/appmanifest_*.acf`,
      ])
      .pipe(
        Effect.map(({ stdout }) => stdout),
        Effect.catchTag("DockerError", (error: DockerError) =>
          Effect.logWarning("Reading app manifests failed", {
            jobId: job.jobId,
            error: error.message,
          }).pipe(Effect.as(undefined)),
        ),
      );

  /**
   * Опрос манифеста цели: этап `downloading`, как только у цели появился
   * размер загрузки, `InstallProgress` при изменении байтов загрузки, итог
   * — поля манифеста со `StateFlags 4`. Ход установки — любое изменение байтов
   * загрузки и распаковки (`BytesStaged`: после загрузки Steam распаковывает и
   * проверяет) или `StateFlags`, а также любое изменение байтов/состояния
   * других манифестов (зависимости); хода нет STALL_TIMEOUT — `Abort`.
   *
   * Процент (спека §4.3): манифест обновляется редко и скачками — вместе с
   * ним берём размер `downloadingDir` (растёт плавнее) и отдаём максимум из
   * двух, не меньше уже отданного в этой задаче (временная гонка — файлы ещё
   * не переехали в манифест/общую библиотеку — не должна дёргать полоску
   * назад). Ограничение `BytesToDownload` — последним шагом, после «не
   * меньше»: Steam может пересчитать сам `BytesToDownload` меньше прежнего, и
   * тогда отчёт должен упасть вместе с ним, а не вылезти за 100%.
   * `BytesToDownload` пока неизвестен или 0 — как раньше, прямое значение
   * манифеста.
   */
  const watch = (job: Job) =>
    Effect.gen(function* () {
      let lastBytes: string | undefined;
      let lastState: string | undefined;
      let lastActivity: string | undefined;
      let lastReported: number | undefined;
      let downloadStarted = false;
      // Общие компоненты до загрузки игры (`componentProgress`).
      const components = new Set<number>();
      let componentsStarted = false;
      let lastComponentBytes: string | undefined;
      let changedAt = yield* Clock.currentTimeMillis;
      // Раз в минуту — «Install progress»; bytesPerMinute считаем от
      // предыдущего такого лога (а не от каждого опроса манифеста) по большему
      // из байтов манифеста и каталога загрузки: манифест обновляется редко и
      // может стоять на месте, пока каталог растёт.
      let lastLoggedAt = changedAt;
      let lastLoggedBytes: number | undefined;
      let loggedBaseline = false;
      while (true) {
        const fields = yield* readManifest(job);
        if (fields?.StateFlags === "4") return fields;
        const activity = yield* readActivity(job);
        const now = yield* Clock.currentTimeMillis;
        const manifestBytes = count(fields?.BytesDownloaded);
        const bytesTotal = count(fields?.BytesToDownload);
        if (!loggedBaseline) {
          // Точка отсчёта для bytesPerMinute — байты на старте опроса, а не
          // на первом логе (иначе первая строка всегда была бы без скорости).
          loggedBaseline = true;
          lastLoggedBytes = Math.max(
            manifestBytes ?? 0,
            yield* measureDownloading(downloadingDir(job)),
          );
        }
        // Поля манифеста для «Install progress»/«Install stalled»; манифеста
        // нет — везде null.
        const manifestLogFields = () => ({
          bytesDownloaded: manifestBytes ?? null,
          bytesToDownload: bytesTotal ?? null,
          bytesStaged: count(fields?.BytesStaged) ?? null,
          bytesToStage: count(fields?.BytesToStage) ?? null,
          stateFlags: fields?.StateFlags ?? null,
        });
        if (manifestBytes !== undefined && bytesTotal !== undefined) {
          let bytesDownloaded = manifestBytes;
          if (bytesTotal > 0 && !downloadStarted) {
            downloadStarted = true;
            yield* emit({
              _tag: "InstallStage",
              jobId: job.jobId,
              stage: "downloading",
            });
          }
          if (bytesTotal > 0) {
            const downloading = yield* measureDownloading(downloadingDir(job));
            bytesDownloaded = Math.max(bytesDownloaded, downloading);
            bytesDownloaded = Math.max(bytesDownloaded, lastReported ?? 0);
            bytesDownloaded = Math.min(bytesDownloaded, bytesTotal);
            lastReported = bytesDownloaded;
          }
          const bytes = `${bytesDownloaded}/${bytesTotal}`;
          // Пока идут компоненты, нули цели не перебивают их процент.
          if (bytes !== lastBytes && (downloadStarted || !componentsStarted)) {
            lastBytes = bytes;
            yield* emit({
              _tag: "InstallProgress",
              jobId: job.jobId,
              bytesDownloaded,
              bytesTotal,
            });
          }
        }
        if (!downloadStarted && activity !== undefined) {
          const progress = componentProgress(activity, job.appId, components);
          if (progress !== undefined) {
            if (!componentsStarted) {
              componentsStarted = true;
              yield* emit({
                _tag: "InstallStage",
                jobId: job.jobId,
                stage: "components",
              });
            }
            const bytes = `${progress.bytesDone}/${progress.bytesTotal}`;
            if (bytes !== lastComponentBytes) {
              lastComponentBytes = bytes;
              yield* emit({
                _tag: "InstallProgress",
                jobId: job.jobId,
                bytesDownloaded: progress.bytesDone,
                bytesTotal: progress.bytesTotal,
              });
            }
          }
        }
        if (
          now - lastLoggedAt >=
          Duration.toMillis(INSTALL_PROGRESS_LOG_EVERY)
        ) {
          const downloadingBytesNow = yield* measureDownloading(
            downloadingDir(job),
          );
          const loggedBytes = Math.max(manifestBytes ?? 0, downloadingBytesNow);
          const bytesPerMinute =
            lastLoggedBytes !== undefined ? loggedBytes - lastLoggedBytes : null;
          yield* Effect.logInfo("Install progress", {
            jobId: job.jobId,
            appId: job.appId,
            ...manifestLogFields(),
            downloadingBytes: downloadingBytesNow,
            bytesPerMinute,
          });
          lastLoggedAt = now;
          lastLoggedBytes = loggedBytes;
        }
        if (fields !== undefined) {
          const state = [
            fields.BytesDownloaded,
            fields.BytesToDownload,
            fields.BytesStaged,
            fields.BytesToStage,
            fields.StateFlags,
          ].join("|");
          if (state !== lastState) {
            lastState = state;
            changedAt = now;
          }
        }
        if (activity !== undefined && activity !== lastActivity) {
          lastActivity = activity;
          changedAt = now;
        }
        if (now - changedAt >= Duration.toMillis(STALL_TIMEOUT)) {
          const downloadingBytesNow = yield* measureDownloading(
            downloadingDir(job),
          );
          yield* Effect.logWarning("Install stalled", {
            jobId: job.jobId,
            appId: job.appId,
            ...manifestLogFields(),
            downloadingBytes: downloadingBytesNow,
            stalledForSeconds: Math.floor((now - changedAt) / 1000),
          });
          return yield* new Abort({ reason: installReasons.stalled });
        }
        yield* Effect.sleep(INSTALL_POLL);
      }
    });

  /**
   * Журнал подключения после `offset` байт (журнал дописывается, а не
   * перезаписывается — старые строки шаблона клиента до этого смещения не
   * считаются); контейнера нет — `Abort(containerGone)`, иначе сбой — только
   * лог (следующий опрос попробует снова).
   */
  const readConnectionLog = (job: Job, offset: number) =>
    docker.exec(job.name, connectionLogTail(offset)).pipe(
      Effect.map(({ stdout }) => stdout),
      Effect.catchIf(isGone, (cause) =>
        Effect.fail(new Abort({ reason: installReasons.containerGone, cause })),
      ),
      Effect.catchTag("DockerError", (error: DockerError) =>
        Effect.logWarning("Reading the Steam connection log failed", {
          jobId: job.jobId,
          error: error.message,
        }).pipe(Effect.as("")),
      ),
    );

  /**
   * Ждёт признак входа Steam (`awaitSteamLogon`, фазы и таймауты — там):
   * журнал так и не пошёл за STALL_TIMEOUT — `Abort(stalled)` (это не отказ
   * во входе); вход не принят — `Abort(steamLogin)`, и если вход был вписан
   * этим запуском, предупреждение в лог (владелец узнает о поломке формата).
   */
  const waitForSteamLogon = (job: Job, offset: number) =>
    Effect.gen(function* () {
      const outcome = yield* awaitSteamLogon({
        read: readConnectionLog(job, offset),
        poll: INSTALL_POLL,
        logTimeout: STALL_TIMEOUT,
        loginTimeout: Duration.seconds(job.steamLoginTimeoutSeconds),
      });
      if (outcome === "ok") return;
      if (outcome === "noLog")
        return yield* new Abort({ reason: installReasons.stalled });
      if (job.seeded)
        yield* Effect.logWarning("Seeded Steam login was not accepted", {
          jobId: job.jobId,
          userId: job.userId,
        });
      return yield* new Abort({ reason: installReasons.steamLogin });
    });

  /**
   * Слои → контейнер → профиль (нет профиля и входа — сразу `steamLogin`) →
   * посев входа (есть что сеять) → заготовка манифеста → смещение журнала →
   * старт → ждём вход Steam → загрузка. Этапы для экрана загрузки (спека §2,
   * §4.3): `preparing` сразу, `login` перед ожиданием входа, `downloading` —
   * как только Steam вошёл.
   */
  const download = (job: Job) =>
    Effect.gen(function* () {
      yield* emit({
        _tag: "InstallStage",
        jobId: job.jobId,
        stage: "preparing",
      });
      const startFailed = (cause: unknown) =>
        new Abort({ reason: installReasons.dockerStart, cause });
      yield* prepare(job.overlays).pipe(
        withServices,
        Effect.mapError(startFailed),
      );
      yield* docker
        .create(installSpec(config, job, sessionPassword()))
        .pipe(Effect.mapError(startFailed));
      // Профиль, посев входа, манифест, журнал и старт — по одному монтированию
      // volatile-слоя клиента.
      const { from, logOffset } = yield* Effect.scoped(
        Effect.gen(function* () {
          // withServices заменил бы весь контекст вместе со Scope.
          yield* holdVolumes(job.overlays).pipe(
            Effect.provideService(AgentConfig, config),
            Effect.provideService(DockerClient, docker),
            Effect.mapError(startFailed),
          );
          const from = yield* restoreProfile({
            container: job.name,
            userId: job.userId,
            profile: job.profile,
          }).pipe(
            withServices,
            Effect.mapError(
              (cause) =>
                new Abort({ reason: installReasons.profileRestore, cause }),
            ),
          );
          if (job.steamLoginResetAt !== undefined) {
            yield* clearSteamLogin({ container: job.name }).pipe(
              withServices,
              Effect.mapError(
                (cause) =>
                  new Abort({ reason: installReasons.profileRestore, cause }),
              ),
            );
            job.loginResetAt = job.steamLoginResetAt;
          }
          // Пустой дом и нечем войти, или этот запуск сам стёр вход и нового
          // посева нет, — установщик без входа ждал бы QR, которого никто не
          // видит. Без этой проверки он держал бы единственный слот установки
          // gamestore-воркера до STEAM_CLIENT_START_TIMEOUT. Коммита профиля
          // при Abort не происходит (`fail` его не делает), так что стирание
          // и его эхо в этой ветке ни на что не влияют — том просто уберут.
          if (
            job.steamLogin === null &&
            (from === "empty" || job.loginResetAt !== undefined)
          )
            return yield* new Abort({ reason: installReasons.steamLogin });
          if (job.steamLogin !== null) {
            yield* seedSteamLogin({
              container: job.name,
              seed: job.steamLogin,
            }).pipe(
              withServices,
              Effect.mapError(
                (cause) =>
                  new Abort({ reason: installReasons.profileRestore, cause }),
              ),
            );
            job.seeded = true;
            job.seedPutAt = job.steamLogin.putAt;
          }
          const mtime = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          yield* docker
            .putArchive(
              job.name,
              STEAMAPPS_DIR,
              singleFileTar(
                manifestName(job.appId),
                new TextEncoder().encode(stubManifest(job.appId)),
                { uid: 1000, gid: 1000, mode: 0o644, mtime },
              ),
            )
            .pipe(Effect.mapError(startFailed));
          // Overlay дома уже смонтирован (его lower — общий шаблон клиента):
          // журнал может содержать старые строки до старта этого контейнера.
          const logOffset = yield* docker
            .archiveSize(job.name, CONNECTION_LOG)
            .pipe(
              Effect.catchIf(isGone, () => Effect.succeed(0)),
              Effect.mapError(startFailed),
            );
          yield* docker.start(job.name).pipe(Effect.mapError(startFailed));
          return { from, logOffset };
        }),
      );
      yield* Effect.logInfo("Installer container started", {
        jobId: job.jobId,
        appId: job.appId,
        profile: from,
        steamLoginSeeded: job.seeded,
        steamLoginCleared: job.loginResetAt !== undefined,
      });
      job.tails = yield* startTails({
        container: job.name,
        overlays: job.overlays,
        files: STEAM_LOG_FILES.install,
        meta: { installJobId: job.jobId },
        fromNow: false,
      }).pipe(
        Effect.provideService(DockerClient, docker),
        Effect.provideService(Scope.Scope, job.scope),
      );
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "login" });
      yield* waitForSteamLogon(job, logOffset);
      // Вход принят, но до скачивания Steam ещё десятки секунд готовится
      // (данные библиотеки, общие компоненты Windows): `downloading` — когда у
      // цели появится размер загрузки (`watch`).
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "library" });
      return yield* watch(job);
    });

  /**
   * Игра скачана: профиль → контейнер и тома (overlay размонтирован) → перенос
   * новых приложений → шаблон префикса Proton (ждём не дольше
   * `TEMPLATE_INSTALL_WAIT`, дальше он собирается в фоне) → `InstallFinished` →
   * scratch. Профиль не сохранён — только лог: следующая сессия возьмёт
   * предыдущую версию, игра в библиотеке нужнее.
   */
  const finish = (job: Job, manifest: Record<string, string>) =>
    Effect.gen(function* () {
      job.phase = "finishing";
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "moving" });
      const sizeBytes = count(manifest.SizeOnDisk) ?? 0;
      const buildId = manifest.buildid ?? "";
      const saved = yield* saveProfile({
        container: job.name,
        userId: job.userId,
        baseVersion: job.profile?.version ?? null,
        steamLoginSeeded: job.seeded,
        ...(job.seedPutAt !== undefined
          ? { steamLoginPutAt: job.seedPutAt }
          : {}),
        ...(job.loginResetAt !== undefined
          ? { steamLoginResetAt: job.loginResetAt }
          : {}),
      }).pipe(withServices, Effect.result);
      if (Result.isFailure(saved))
        yield* Effect.logError("profile-unsaved", {
          jobId: job.jobId,
          userId: job.userId,
          stage: saved.failure.stage,
          error: saved.failure.message,
        });
      // Хвосты журналов дочитываются до конца раньше остановки контейнера —
      // иначе последние строки Steam и его stdout/stderr потеряются.
      yield* job.tails?.finish ?? Effect.void;
      const stopFailed = (cause: unknown) =>
        new Abort({ reason: installReasons.stop, cause });
      yield* docker
        .stop(job.name, STOP_TIMEOUT_SEC)
        .pipe(
          Effect.andThen(docker.remove(job.name)),
          Effect.mapError(stopFailed),
        );
      yield* removeVolumes(job.overlays).pipe(
        withServices,
        Effect.mapError(stopFailed),
      );
      const { upper, lower } = job.overlays.apps;
      const promoteFailed = (cause: unknown) =>
        new Abort({ reason: installReasons.promote, cause });
      const plan = yield* Effect.try({
        try: () => planPromotion(upper, lower),
        catch: promoteFailed,
      });
      if (
        !plan.moves.some((move) => move.appId === job.appId) &&
        !plan.existing.includes(job.appId)
      )
        return yield* promoteFailed(
          `app ${job.appId} is not unpacked in the install layer`,
        );
      yield* Effect.try({
        try: () => applyPromotion(plan, lower),
        catch: promoteFailed,
      });
      // Первая сессия игрока — уже с шаблоном (без `sync()` Proton в ней).
      const prefixTemplate = yield* templates.ensure(job.appId).pipe(
        Effect.timeoutOrElse({
          duration: TEMPLATE_INSTALL_WAIT,
          orElse: () => Effect.succeed("pending" as const),
        }),
      );
      yield* Effect.logInfo("Install finished", {
        jobId: job.jobId,
        appId: job.appId,
        promoted: plan.moves.map((move) => move.appId),
        alreadyInLibrary: plan.existing,
        sizeBytes,
        buildId,
        profileSaved: Result.isSuccess(saved),
        prefixTemplate,
      });
      // Установщик свободен до отчёта: оркестратор может сразу прислать следующую.
      if (current === job) current = undefined;
      yield* emit({
        _tag: "InstallFinished",
        jobId: job.jobId,
        sizeBytes,
        buildId,
      });
      yield* removeScratch(job.overlays).pipe(
        withServices,
        Effect.catchTag("OverlayError", (error) =>
          Effect.logWarning("Removing install scratch failed", {
            jobId: job.jobId,
            error: error.message,
          }),
        ),
      );
    });

  /** Сбой/отмена: контейнер, тома и scratch убрать (библиотеку не трогаем), `InstallFailed`. */
  const fail = (job: Job, abort: Abort) =>
    Effect.gen(function* () {
      yield* Effect.logError("Install failed", {
        jobId: job.jobId,
        appId: job.appId,
        reason: abort.reason,
        cause: abort.cause,
      });
      // До удаления контейнера — дочитать хвосты журналов (best-effort).
      yield* job.tails?.finish ?? Effect.void;
      const removed = yield* docker.remove(job.name).pipe(
        Effect.as(true),
        Effect.catchTag("DockerError", (error) =>
          Effect.logError("Removing installer container failed", {
            jobId: job.jobId,
            error: error.message,
          }).pipe(Effect.as(false)),
        ),
      );
      // Контейнер не удалён — его тома смонтированы: слои не трогаем (уберёт старт агента).
      if (removed) yield* cleanupLogged(job.overlays);
      if (current === job) current = undefined;
      yield* failed(job.jobId, abort.reason);
    });

  /**
   * Контейнер → код обмена (`putArchive`, секрет распаковывается только
   * здесь) → старт → этапы `login` (сразу после старта — Legendary входит
   * первым делом) → `downloading` (первый `Size`) → опрос вывода
   * (`watchEgs`). `install` — каталог scratch заводится заранее (bind
   * несуществующего каталога Docker создаёт от root, агенту потом не
   * удалить); `update` биндит игру в библиотеке прямо, каталога заводить не
   * нужно.
   */
  const downloadEgs = (job: EgsJob) =>
    Effect.gen(function* () {
      yield* emit({
        _tag: "InstallStage",
        jobId: job.jobId,
        stage: "preparing",
      });
      const startFailed = (cause: unknown) =>
        new Abort({ reason: installReasons.dockerStart, cause });
      if (!job.update)
        yield* Effect.try({
          try: () => mkdirSync(egsScratchDir(config, job.jobId), { recursive: true }),
          catch: startFailed,
        });
      yield* docker
        .create(egsInstallSpec(config, job))
        .pipe(Effect.mapError(startFailed));
      // Секрет распаковывается ровно здесь, прямо в тело запроса Docker —
      // ни в env контейнера, ни в лог/ошибку он не попадает.
      yield* putExchangeCode(docker, job.name, job.exchangeCode).pipe(
        Effect.mapError(startFailed),
      );
      yield* docker.start(job.name).pipe(Effect.mapError(startFailed));
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "login" });
      return yield* watchEgs(job);
    });

  /**
   * Опрос вывода `cg-egs-install` (`docker logs` — целиком при каждом
   * вызове, поэтому ведём смещение сами; `logs` отдаёт stdout и stderr
   * вперемешку — настоящий Legendary 0.21.1 пишет прогресс в stderr):
   * `Size` — этап `downloading`, `Progress` — `InstallProgress` при
   * изменении, `Done` — запоминаем итог, но не возвращаем его сразу. Нет
   * роста `downloadedBytes` дольше `EGS_STALL_AFTER` (окно начинается с
   * первой `Size`, не с начала наблюдения) — одна попытка прервать зависшую
   * закачку на окно (окно начинается заново после попытки).
   *
   * Контейнер вышел — читаем лог ещё раз (маркер `CG-EGS-DONE`/
   * `CG-EGS-LOGIN-FAILED` печатает сам скрипт перед выходом — между
   * последним `logs` в цикле и этим `inspect` есть гонка, маркер мог
   * появиться только теперь), затем код выхода через `docker.wait` — он и
   * решает итог (EXIT-ловушка скрипта к этому моменту уже разлогинилась):
   * `3` — отказ входа, `0` и был `Done` — готово, иначе — общий отказ
   * установщика (три попытки `cg-egs-install` исчерпаны без маркера или
   * само Legendary упало — контракт см. Task 3).
   */
  const watchEgs = (job: EgsJob) =>
    Effect.gen(function* () {
      let offset = 0;
      let bytesTotal: number | undefined;
      let bytesDownloaded = 0;
      let lastReported: string | undefined;
      let downloadStarted = false;
      let lastGrowAt: number | undefined;
      let doneResult: { version: string; sizeBytes: number } | undefined;

      const readChunk = () =>
        Effect.gen(function* () {
          const text = yield* docker.logs(job.name).pipe(
            Effect.catchIf(isGone, (cause) =>
              Effect.fail(
                new Abort({ reason: installReasons.containerGone, cause }),
              ),
            ),
            Effect.catchTag("DockerError", (error: DockerError) =>
              Effect.logWarning("Reading the EGS installer log failed", {
                jobId: job.jobId,
                error: error.message,
              }).pipe(Effect.as(undefined)),
            ),
          );
          if (text === undefined) return;
          const chunk = text.slice(offset);
          offset = text.length;
          for (const line of chunk.split("\n")) {
            const event = parseLegendaryLine(line);
            if (event === undefined) continue;
            if (event._tag === "Done") {
              doneResult = { version: event.version, sizeBytes: event.sizeBytes };
            } else if (event._tag === "Size") {
              bytesTotal = event.downloadBytes;
              if (!downloadStarted) {
                downloadStarted = true;
                // Окно простоя считаем от первой `Size`, не от начала
                // наблюдения — иначе время ожидания входа/метаданных само
                // съедает окно, и первый же `pkill` убивает здоровую закачку.
                lastGrowAt = yield* Clock.currentTimeMillis;
                yield* emit({
                  _tag: "InstallStage",
                  jobId: job.jobId,
                  stage: "downloading",
                });
              }
            } else if (event._tag === "Progress") {
              if (event.downloadedBytes > bytesDownloaded)
                lastGrowAt = yield* Clock.currentTimeMillis;
              bytesDownloaded = event.downloadedBytes;
              const total = bytesTotal ?? bytesDownloaded;
              const key = `${bytesDownloaded}/${total}`;
              if (key !== lastReported) {
                lastReported = key;
                yield* emit({
                  _tag: "InstallProgress",
                  jobId: job.jobId,
                  bytesDownloaded,
                  bytesTotal: total,
                });
              }
            }
          }
        });

      while (true) {
        yield* readChunk();
        const now = yield* Clock.currentTimeMillis;
        if (
          downloadStarted &&
          lastGrowAt !== undefined &&
          now - lastGrowAt >= Duration.toMillis(EGS_STALL_AFTER)
        ) {
          yield* docker.exec(job.name, EGS_STALL_KILL_CMD).pipe(
            Effect.catchTag("DockerError", (error) =>
              Effect.logWarning("Interrupting the stalled EGS download failed", {
                jobId: job.jobId,
                error: error.message,
              }),
            ),
          );
          // Новое окно: если зависание продолжится, попытка повторится.
          lastGrowAt = now;
        }
        const info = yield* docker.inspect(job.name).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Inspecting the EGS installer failed", {
              jobId: job.jobId,
              error: error.message,
            }).pipe(Effect.as(undefined)),
          ),
        );
        if (info === undefined)
          return yield* new Abort({ reason: installReasons.containerGone });
        if (!info.running) {
          // Гонка с `logs`: маркер мог появиться между последним чтением
          // выше и этим `inspect` — дочитываем лог до решения по коду выхода.
          yield* readChunk();
          const exitCode = yield* docker.wait(job.name).pipe(
            Effect.catchTag("DockerError", (error) =>
              Effect.logWarning(
                "Waiting for the EGS installer exit code failed",
                { jobId: job.jobId, error: error.message },
              ).pipe(Effect.as(undefined)),
            ),
          );
          if (exitCode === 3)
            return yield* new Abort({ reason: epicInstallLoginReason });
          if (exitCode === 0 && doneResult !== undefined) return doneResult;
          return yield* new Abort({ reason: installReasons.egsFailed });
        }
        yield* Effect.sleep(INSTALL_POLL);
      }
    });

  /**
   * Убрать каталог scratch загрузки EGS (`egsScratchDir`), не падая на
   * ошибке — используется и при успехе (`finishEgs`), и при сбое
   * (`failEgs`), только для `install` (у `update` отдельного каталога нет).
   */
  const removeEgsScratch = (jobId: string) =>
    Effect.tryPromise({
      try: () =>
        rmAsync(egsScratchDir(config, jobId), {
          recursive: true,
          force: true,
        }),
      catch: (cause) => cause,
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Removing the EGS install scratch dir failed", {
          jobId,
          error: String(cause),
        }),
      ),
    );

  /**
   * Игра скачана: контейнер остановлен и удалён → (`install`) запись
   * `app.json` в сам каталог scratch *до* переноса (единый `rename` уносит
   * и игру, и метаданные — крах между записью и переносом не может оставить
   * ни игру без `app.json`, ни наполовину написанный файл), затем `rename`
   * каталога scratch в библиотеку (прежний каталог той же игры, если он там
   * чудом есть, — в корзину той же библиотеки, как при удалении игры, и
   * корзина сразу же очищается — как у Steam) → `InstallFinished` →
   * `templates.ensure`, как у Steam → scratch убран (агенту, не root — EGS
   * не использует overlay, каталог и так уже uid 1000). При `update`
   * переноса нет: установщик писал прямо в `egsGameDir`, `app.json`
   * переписывается через временный файл + `rename` (атомарно на месте).
   */
  const finishEgs = (
    job: EgsJob,
    result: { readonly version: string; readonly sizeBytes: number },
  ) =>
    Effect.gen(function* () {
      job.phase = "finishing";
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "moving" });
      const stopFailed = (cause: unknown) =>
        new Abort({ reason: installReasons.stop, cause });
      yield* docker
        .stop(job.name, STOP_TIMEOUT_SEC)
        .pipe(
          Effect.andThen(docker.remove(job.name)),
          Effect.mapError(stopFailed),
        );
      const promoteFailed = (cause: unknown) =>
        new Abort({ reason: installReasons.promote, cause });
      const target = egsGameDir(config, job.appName);
      const stamp = String(yield* Clock.currentTimeMillis);
      const appRecord = JSON.stringify({
        appId: job.appId,
        appName: job.appName,
        version: result.version,
      });
      if (!job.update) {
        // Легендари пишет игру в `/install/<appName>` (бинд `egsScratchDir`
        // в `/install` — Task 3), сам `egsScratchDir` переносить целиком
        // нельзя: это каталог-бинд, а не каталог игры.
        const from = join(egsScratchDir(config, job.jobId), job.appName);
        yield* Effect.try({
          try: () => {
            const appFile = join(from, EGS_APP_FILE);
            mkdirSync(dirname(appFile), { recursive: true });
            writeFileSync(appFile, appRecord);
            mkdirSync(egsGamesDir(config), { recursive: true });
            if (existsSync(target)) {
              const trash = join(config.libraryDir, TRASH_DIR);
              mkdirSync(trash, { recursive: true });
              renameSync(target, join(trash, `${job.appName}-${stamp}`));
            }
            renameSync(from, target);
          },
          catch: promoteFailed,
        });
        yield* clearTrash.pipe(
          Effect.catchTag("GameRemovalError", (error) =>
            Effect.logWarning("Emptying the library trash failed", {
              jobId: job.jobId,
              appId: job.appId,
              error: error.message,
            }),
          ),
          Effect.catchDefect((defect) =>
            Effect.logWarning("Emptying the library trash failed", {
              jobId: job.jobId,
              appId: job.appId,
              defect: String(defect),
            }),
          ),
        );
      } else {
        yield* Effect.try({
          try: () => {
            const appFile = join(target, EGS_APP_FILE);
            const tmpFile = `${appFile}.tmp-${stamp}`;
            mkdirSync(dirname(appFile), { recursive: true });
            writeFileSync(tmpFile, appRecord);
            renameSync(tmpFile, appFile);
          },
          catch: promoteFailed,
        });
      }
      yield* Effect.logInfo("EGS install finished", {
        jobId: job.jobId,
        appId: job.appId,
        appName: job.appName,
        sizeBytes: result.sizeBytes,
        buildId: result.version,
      });
      if (current === job) current = undefined;
      yield* emit({
        _tag: "InstallFinished",
        jobId: job.jobId,
        sizeBytes: result.sizeBytes,
        buildId: result.version,
      });
      yield* templates.ensure(job.appId).pipe(
        Effect.timeoutOrElse({
          duration: TEMPLATE_INSTALL_WAIT,
          orElse: () => Effect.succeed("pending" as const),
        }),
      );
      if (!job.update) yield* removeEgsScratch(job.jobId);
    });

  /** Сбой/отмена установки EGS: контейнер убрать (библиотеку не трогаем), `InstallFailed`. */
  const failEgs = (job: EgsJob, abort: Abort) =>
    Effect.gen(function* () {
      yield* Effect.logError("EGS install failed", {
        jobId: job.jobId,
        appId: job.appId,
        appName: job.appName,
        reason: abort.reason,
        cause: abort.cause,
      });
      const removed = yield* docker.remove(job.name).pipe(
        Effect.as(true),
        Effect.catchTag("DockerError", (error) =>
          Effect.logError("Removing the EGS installer container failed", {
            jobId: job.jobId,
            error: error.message,
          }).pipe(Effect.as(false)),
        ),
      );
      // Контейнер не удалён — его bind смонтирован: каталог не трогаем
      // (уберёт reconcile следующего старта). Update — бинд самой игры,
      // убирать нечего в любом случае.
      if (removed && !job.update) yield* removeEgsScratch(job.jobId);
      if (current === job) current = undefined;
      yield* failed(job.jobId, abort.reason);
    });

  const lifecycleEgs = (job: EgsJob) =>
    Effect.gen(function* () {
      const outcome = yield* Effect.raceFirst(
        downloadEgs(job).pipe(
          Effect.map((result) => ({ cancelled: false as const, result })),
        ),
        Deferred.await(job.cancelRequested).pipe(
          Effect.as({ cancelled: true as const }),
        ),
      );
      if (outcome.cancelled)
        return yield* new Abort({ reason: installReasons.cancelled });
      yield* finishEgs(job, outcome.result);
    }).pipe(
      Effect.catchTag("InstallAbort", (abort) => failEgs(job, abort)),
      Effect.catchDefect((defect) =>
        failEgs(
          job,
          new Abort({ reason: installReasons.unexpected, cause: defect }),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (current === job) current = undefined;
        }),
      ),
    );

  /** Ветка `install` для `job.egs` (EGS, Legendary) — Steam-ветка не затронута. */
  const installEgs = (command: InstallGame, egs: EgsInstall) =>
    Effect.gen(function* () {
      if (!isValidId(egs.appName)) {
        yield* Effect.logError("Rejected invalid EGS InstallGame", {
          jobId: command.jobId,
          appName: egs.appName,
        });
        return yield* failed(command.jobId, installReasons.invalidCommand);
      }
      // `update` без установленной игры: бинд `egsGameDir` в контейнер
      // создал бы сам Docker (от root, пустым) — и установщик бы просто
      // ничего не обновил. Отказ до старта контейнера, не после.
      if (egs.update && !existsSync(egsGameDir(config, egs.appName))) {
        yield* Effect.logError("Rejected EGS update for a missing game", {
          jobId: command.jobId,
          appName: egs.appName,
        });
        return yield* failed(command.jobId, installReasons.egsGameMissing);
      }
      // EGS не использует SCRATCH_DIR клиента (нет overlay) — только ФС библиотеки.
      const scratchRoot = Option.getOrElse(config.installScratchDir, () => "");
      if (!(yield* hasFreeSpace(freeSpace, scratchRoot, config.minFreeGb)))
        return yield* failed(command.jobId, installReasons.noSpace);
      const job: EgsJob = {
        jobId: command.jobId,
        appId: command.appId,
        appName: egs.appName,
        exchangeCode: egs.exchangeCode,
        update: egs.update,
        name: egsInstallContainerName(command.jobId),
        cancelRequested: yield* Deferred.make<void>(),
        phase: "downloading",
      };
      current = job;
      yield* Effect.logInfo("InstallGame (EGS) accepted", {
        jobId: job.jobId,
        appId: job.appId,
        appName: job.appName,
        update: job.update,
      });
      yield* Effect.forkIn(lifecycleEgs(job), scope);
    });

  const lifecycle = (job: Job) =>
    Effect.gen(function* () {
      const outcome = yield* Effect.raceFirst(
        download(job).pipe(
          Effect.map((manifest) => ({ cancelled: false as const, manifest })),
        ),
        Deferred.await(job.cancelRequested).pipe(
          Effect.as({ cancelled: true as const }),
        ),
      );
      if (outcome.cancelled)
        return yield* new Abort({ reason: installReasons.cancelled });
      yield* finish(job, outcome.manifest);
    }).pipe(
      Effect.catchTag("InstallAbort", (abort) => fail(job, abort)),
      // Ошибка в коде (дефект) — тоже сбой задачи: контейнер и слои убрать,
      // оркестратору — `InstallFailed`, установщик свободен.
      Effect.catchDefect((defect) =>
        fail(
          job,
          new Abort({ reason: installReasons.unexpected, cause: defect }),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (current === job) current = undefined;
        }),
      ),
      // Подстраховка на любой исход `lifecycle` (в т. ч. прямое прерывание
      // этого fiber — например, при завершении агента): скоуп установки
      // закрывается всегда, fiber хвостов, форкнутые в нём, не остаются
      // висеть, даже если `fail`/`finish` выше по какой-то причине не
      // позвали `job.tails.finish` сами (Issue #2).
      Effect.ensuring(Scope.close(job.scope, Exit.void)),
    );

  const install = (command: InstallGame) =>
    Effect.gen(function* () {
      if (
        !isValidId(command.jobId) ||
        !isValidId(command.userId) ||
        !Number.isSafeInteger(command.appId) ||
        command.appId <= 0
      ) {
        // Docker не трогаем: значения уходят в имена, тома и пути.
        yield* Effect.logError("Rejected invalid InstallGame", {
          jobId: command.jobId,
          appId: command.appId,
        });
        return yield* failed(command.jobId, installReasons.invalidCommand);
      }
      if (current !== undefined) {
        if (current.jobId === command.jobId)
          return yield* Effect.logInfo("InstallGame for the running job", {
            jobId: command.jobId,
          });
        yield* Effect.logWarning("Installer busy", {
          jobId: command.jobId,
          running: current.jobId,
        });
        return yield* failed(command.jobId, installReasons.busy);
      }
      if (command.egs !== undefined) return yield* installEgs(command, command.egs);
      // Игра качается в INSTALL_SCRATCH_DIR (та же ФС, что библиотека), клиент
      // Steam установщика пишет в SCRATCH_DIR: запас нужен на обеих ФС.
      const scratchRoot = Option.getOrElse(config.installScratchDir, () => "");
      for (const dir of [scratchRoot, config.scratchDir])
        if (!(yield* hasFreeSpace(freeSpace, dir, config.minFreeGb)))
          return yield* failed(command.jobId, installReasons.noSpace);
      const job: Job = {
        jobId: command.jobId,
        appId: command.appId,
        userId: command.userId,
        profile: command.profile,
        steamLogin: command.steamLogin,
        steamLoginTimeoutSeconds: command.steamLoginTimeoutSeconds,
        steamLoginResetAt: command.steamLoginResetAt,
        name: installContainerName(command.jobId),
        overlays: installLayers(config, command.jobId),
        cancelRequested: yield* Deferred.make<void>(),
        phase: "downloading",
        seeded: false,
        seedPutAt: undefined,
        loginResetAt: undefined,
        tails: undefined,
        scope: yield* Scope.make(),
      };
      current = job;
      yield* Effect.logInfo("InstallGame accepted", {
        jobId: job.jobId,
        appId: job.appId,
        profileVersion: job.profile?.version ?? null,
      });
      yield* Effect.forkIn(lifecycle(job), scope);
    });

  const cancel = (jobId: string) =>
    Effect.gen(function* () {
      if (!isValidId(jobId))
        return yield* Effect.logError(
          "Ignored CancelInstall with an invalid jobId",
          { jobId },
        );
      if (current?.jobId === jobId) {
        if (current.phase === "finishing")
          return yield* Effect.logInfo(
            "CancelInstall after the download finished: completing",
            { jobId },
          );
        yield* Deferred.succeed(current.cancelRequested, undefined);
        return;
      }
      // Неизвестная задача (уже закончилась или не начиналась): оркестратору
      // нужен итог — установки здесь нет.
      yield* failed(jobId, installReasons.cancelled);
    });

  /**
   * Установки прошлого запуска агента не продолжаются: контейнеры `cg.install`,
   * их тома и каталоги `<INSTALL_SCRATCH_DIR>/<jobId>` (apps) и
   * `<SCRATCH_DIR>/.install/<jobId>` (клиент) удаляются (оркестратор пометит
   * задачи failed по `installs`). Каталоги сессий `<SCRATCH_DIR>/<id>` не
   * читаются и не трогаются.
   *
   * EGS (`egsScratchDir`, `<INSTALL_SCRATCH_DIR>/egs-<jobId>`) отдельного
   * кода здесь не требует: `egs-<jobId>` проходит `isValidId` (дефис
   * разрешён), попадает в `ids` тем же циклом `readdirSync` по
   * `installScratchDir`, и `cleanupLogged(installLayers(config, id))` ниже
   * для такого `id` лишь удаляет несуществующие overlay-тома (404 —
   * допустимо) и каталог `<root>/egs-<jobId>` от root — тот самый scratch
   * EGS. Контейнеры-установщики EGS (если остались) убираются общим циклом
   * по метке `cg.install` выше — её значение у EGS то же, что и у Steam:
   * голый `jobId`, без префикса `egs-` (он есть только у имени каталога
   * scratch, не у метки).
   */
  const reconcile = Effect.gen(function* () {
    const ids = new Set<string>();
    for (const container of yield* docker.listByLabel(INSTALL_LABEL)) {
      yield* Effect.logInfo("Removing leftover installer container", {
        name: container.name,
      });
      yield* docker.remove(container.name).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing leftover installer failed", {
            name: container.name,
            error: error.message,
          }),
        ),
      );
      const id = container.labels[INSTALL_LABEL] ?? "";
      if (isValidId(id)) ids.add(id);
    }
    for (const volume of yield* docker.listVolumes(INSTALL_LABEL)) {
      const id = volume.labels[INSTALL_LABEL] ?? "";
      if (isValidId(id)) ids.add(id);
    }
    const roots = [
      Option.getOrElse(config.installScratchDir, () => ""),
      join(config.scratchDir, INSTALL_CLIENT_DIR),
    ];
    for (const root of roots) {
      const dirs = yield* Effect.try(() =>
        readdirSync(root, { withFileTypes: true }),
      ).pipe(
        Effect.catch((error) =>
          (isMissing(error)
            ? Effect.void
            : Effect.logWarning("Reading an install scratch dir failed", {
                dir: root,
                error: String(error),
              })
          ).pipe(Effect.as([])),
        ),
      );
      for (const dir of dirs)
        if (dir.isDirectory() && isValidId(dir.name)) ids.add(dir.name);
    }
    for (const id of ids) {
      yield* Effect.logInfo("Removing leftover install layers", { jobId: id });
      const overlays = installLayers(config, id);
      // Агент мог упасть посреди старта: тома держит помощник hold (иначе 409).
      yield* docker.remove(holdName(overlays)).pipe(
        Effect.catchTag("DockerError", (error) =>
          Effect.logWarning("Removing helper container failed", {
            name: holdName(overlays),
            error: error.message,
          }),
        ),
      );
      yield* cleanupLogged(overlays);
    }
  });

  /** Удаления игр и очистка корзины — по одному (общие корзина и помощник). */
  const removals = yield* Semaphore.make(1);
  /**
   * `appId`, для которых уже идёт `removeGame` (ждут семафор `removals` или
   * выполняются): повторная `DeleteGame` для того же приложения (оркестратор
   * повторяет недоставленную команду после переподключения) не запускает
   * второе удаление — результат первого отвечает и на неё.
   */
  const pendingDeletes = new Set<number>();
  const deleteFailed = (appId: number, reason: string) =>
    emit({ _tag: "GameDeleteFailed", appId, reason });
  const clearTrash = emptyTrash.pipe(
    Effect.provideService(AgentConfig, config),
    Effect.provideService(DockerClient, docker),
  );

  /**
   * Манифест и каталоги игры (включая шаблон префикса `compatdata/<appId>`,
   * см. `GameRemoval.planRemoval`) — `rename` в корзину (игра сразу пропадает
   * из библиотеки), затем корзина очищается. Установка той же игры — отказ:
   * её перенос в библиотеку столкнулся бы с удалением; живой контейнер с
   * `cg.app=<appId>` (сессия или установщик) — тоже отказ (защита от гонки
   * с устаревшей проверкой api/оркестратора); сборка шаблона префикса для
   * этой игры (`PrefixTemplates.building`) — тоже отказ, до переноса в
   * корзину.
   *
   * Оркестратор по `GameDeleted` убирает игру, по `GameDeleteFailed` считает
   * её установленной — поэтому итог отражает, видит ли Steam игру: перенос
   * удался — `GameDeleted`, даже если корзину очистить не вышло (только
   * предупреждение: её дочистит следующее удаление или старт агента); перенос
   * сорвался и откатился — `GameDeleteFailed`; откат тоже не удался (манифеста
   * в `steamapps` уже нет) — `GameDeleted` с ошибкой в логе.
   */
  const removeGame = (appId: number) =>
    Effect.gen(function* () {
      if (current?.appId === appId) {
        yield* Effect.logWarning("DeleteGame while the app is installing", {
          appId,
          jobId: current.jobId,
        });
        return yield* deleteFailed(appId, deleteReasons.installing);
      }
      let plan = yield* Effect.try({
        try: () => planRemoval(join(config.libraryDir, "steamapps"), appId),
        catch: removalError,
      });
      if (plan === undefined) {
        const egsGame = findEgsGame(config, appId);
        if (Option.isSome(egsGame))
          plan = yield* Effect.try({
            try: () =>
              planEgsRemoval(
                join(config.libraryDir, "steamapps"),
                appId,
                egsGame.value.dir,
              ),
            catch: removalError,
          });
      }
      if (plan === undefined) {
        yield* Effect.logInfo("DeleteGame: app is not in the library", {
          appId,
        });
        return yield* emit({ _tag: "GameDeleted", appId });
      }
      // Защита от гонки с оркестратором (его сессия/задача может быть
      // устаревшими данными в БД): живой контейнер с меткой `cg.app` — игра
      // ещё запущена (сессия или сам установщик), как и проверяет
      // `PrefixTemplate.ts` перед переносом шаблона префикса.
      const running = yield* docker
        .listByLabel("cg.app")
        .pipe(Effect.mapError(removalError));
      if (
        running.some(
          (container) => container.labels["cg.app"] === String(appId),
        )
      ) {
        yield* Effect.logWarning(
          "DeleteGame while a container for the app is running",
          { appId },
        );
        return yield* deleteFailed(appId, deleteReasons.running);
      }
      // Сборка шаблона префикса (`PrefixTemplate.ts`) пишет в
      // `compatdata/<appId>` до самого переноса — убирать его в это время
      // нельзя (собьёт сборку или унесёт в корзину то, что Proton ещё пишет).
      if (templates.building(appId)) {
        yield* Effect.logWarning(
          "DeleteGame while the prefix template is building",
          { appId },
        );
        return yield* deleteFailed(appId, deleteReasons.templateBuilding);
      }
      const stamp = String(yield* Clock.currentTimeMillis);
      const moved = yield* Effect.try({
        try: () => moveToTrash(plan, config.libraryDir, stamp),
        catch: (error) =>
          error instanceof TrashMoveError ? error : removalError(error),
      });
      yield* Effect.logInfo("Game moved to trash", { appId, moved });
      // Манифест уже в корзине — по контракту (`GameDeleted`/`GameDeleteFailed`
      // отражают, видит ли Steam игру) это GameDeleted при любом исходе
      // очистки корзины, включая дефект (не только ожидаемую
      // `GameRemovalError`): дочистит следующее удаление или старт агента.
      yield* clearTrash.pipe(
        Effect.catchTag("GameRemovalError", (error) =>
          Effect.logWarning("Emptying the library trash failed", {
            appId,
            error: error.message,
          }),
        ),
        Effect.catchDefect((defect) =>
          Effect.logWarning("Emptying the library trash failed", {
            appId,
            defect: String(defect),
          }),
        ),
      );
      yield* Effect.logInfo("Game deleted", { appId });
      yield* emit({ _tag: "GameDeleted", appId });
    }).pipe(
      Effect.catchTag("TrashMoveError", (error) =>
        error.restored
          ? Effect.logError("DeleteGame failed, game restored", {
              appId,
              error: error.message,
            }).pipe(Effect.andThen(deleteFailed(appId, error.message)))
          : Effect.logError(
              "DeleteGame failed and could not be rolled back; the manifest stays in the trash",
              { appId, error: error.message },
            ).pipe(Effect.andThen(emit({ _tag: "GameDeleted", appId }))),
      ),
      Effect.catchTag("GameRemovalError", (error) =>
        Effect.logError("DeleteGame failed", {
          appId,
          error: error.message,
        }).pipe(Effect.andThen(deleteFailed(appId, error.message))),
      ),
      Effect.catchDefect((defect) =>
        Effect.logError("DeleteGame failed", { appId, defect }).pipe(
          Effect.andThen(deleteFailed(appId, String(defect))),
        ),
      ),
      removals.withPermit,
    );

  const deleteGame = (appId: number) =>
    Effect.gen(function* () {
      if (!Number.isSafeInteger(appId) || appId <= 0) {
        // Значение уходит в путь манифеста.
        yield* Effect.logError("Rejected invalid DeleteGame", { appId });
        return yield* deleteFailed(appId, deleteReasons.invalidCommand);
      }
      if (pendingDeletes.has(appId)) {
        yield* Effect.logInfo("DeleteGame dropped: already removing", {
          appId,
        });
        return;
      }
      pendingDeletes.add(appId);
      yield* Effect.logInfo("DeleteGame accepted", { appId });
      yield* Effect.forkIn(
        removeGame(appId).pipe(
          Effect.ensuring(Effect.sync(() => void pendingDeletes.delete(appId))),
        ),
        scope,
      );
    });

  yield* reconcile;
  // Корзина прошлого запуска (агент упал посреди очистки) — в фоне: удаление
  // десятков ГБ не должно задерживать подключение агента.
  yield* Effect.forkIn(
    clearTrash.pipe(
      Effect.catchTag("GameRemovalError", (error) =>
        Effect.logWarning("Emptying the library trash failed", {
          error: error.message,
        }),
      ),
      removals.withPermit,
    ),
    scope,
  );

  return {
    install,
    cancel,
    deleteGame,
    running: () => (current === undefined ? [] : [current.jobId]),
    reports,
  } satisfies InstallerShape;
});

/**
 * Агент без роли gamestore: установок и удалений не ведёт, команды — защитный
 * отказ.
 */
const disabled = Effect.gen(function* () {
  const reports = yield* Queue.unbounded<AgentReport>();
  return {
    install: (command) =>
      Effect.logWarning("InstallGame on an agent without role gamestore", {
        jobId: command.jobId,
      }).pipe(
        Effect.andThen(
          Queue.offer(reports, {
            _tag: "InstallFailed",
            jobId: command.jobId,
            reason: installReasons.notGamestore,
          }),
        ),
        Effect.asVoid,
      ),
    cancel: (jobId) =>
      Effect.logWarning("CancelInstall on an agent without role gamestore", {
        jobId,
      }),
    deleteGame: (appId) =>
      Effect.logWarning("DeleteGame on an agent without role gamestore", {
        appId,
      }).pipe(
        Effect.andThen(
          Queue.offer(reports, {
            _tag: "GameDeleteFailed",
            appId,
            reason: deleteReasons.notGamestore,
          }),
        ),
        Effect.asVoid,
      ),
    running: () => [],
    reports,
  } satisfies InstallerShape;
});

export class Installer extends Context.Service<Installer, InstallerShape>()(
  "@cg/agent/Installer",
) {
  /**
   * С ролью gamestore — убирает установки прошлого запуска (Docker недоступен —
   * ошибка слоя) и принимает команды; без неё — только отказывает.
   */
  static readonly layer: Layer.Layer<Installer, DockerError, Services> =
    Layer.effect(
      Installer,
      Effect.gen(function* () {
        const config = yield* AgentConfig;
        return config.roles.includes("gamestore")
          ? yield* make
          : yield* disabled;
      }),
    );
}
