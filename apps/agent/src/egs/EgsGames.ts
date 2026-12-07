// EGS-игры в общей библиотеке (роль gamestore, установка через Legendary,
// образ сессии с `CG_EGS_MODE` вместо `CG_MODE=install` — Steam не трогается).
// Пути установленной игры, поиск по `appId`, разбор вывода Legendary и спека
// контейнера-установщика. Контракт самого Legendary/`cg-egs-install` —
// Task 3 (images/session/cg-egs-install, cg-egs-meta).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Clock, Duration, Effect, Option, Redacted } from "effect";
import type { AgentConfigValues } from "../config";
import type { ContainerSpec, DockerClientShape } from "../DockerClient";
import { helperSpec } from "../Helper";
import { INSTALL_LABEL } from "../Installer";
import { singleFileTar } from "../profile/codec";

/** Каталог EGS-игр библиотеки: `<LIBRARY_DIR>/steamapps/egs`. */
export const egsGamesDir = (config: AgentConfigValues) =>
  join(config.libraryDir, "steamapps", "egs");

/** Каталог установленной EGS-игры: `egsGamesDir/<appName>`. */
export const egsGameDir = (config: AgentConfigValues, appName: string) =>
  join(egsGamesDir(config), appName);

/**
 * Запись агента о EGS-игре, пишется после установки рядом с метаданными
 * Legendary (`.cg-egs/{installed.json,metadata.json,manifests/}` — их пишет
 * `cg-egs-meta save`, Task 3): `{ appId, appName, version }`. Нужна отдельно
 * от метаданных Legendary — тот знает игру только по `appName`, а
 * `DeleteGame`/`findEgsGame` оперируют `appId`.
 */
export const EGS_APP_FILE = ".cg-egs/app.json";

interface EgsAppRecord {
  readonly appId: number;
  readonly appName: string;
  readonly version: string;
}

export interface EgsGame {
  readonly dir: string;
  readonly appName: string;
  readonly version: string;
}

/** Содержимое `EGS_APP_FILE`, если это похоже на запись агента; иначе `undefined`. */
const readAppRecord = (path: string): EgsAppRecord | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const record = parsed as Partial<EgsAppRecord>;
  if (
    typeof record.appId !== "number" ||
    typeof record.appName !== "string" ||
    typeof record.version !== "string"
  )
    return undefined;
  return { appId: record.appId, appName: record.appName, version: record.version };
};

/**
 * Ищет установленную EGS-игру по `appId`: перебор
 * `egsGamesDir/*\/.cg-egs/app.json` (каталогов — единицы, десятки игр на
 * сервер, полный перебор не дорог). Каталога библиотеки нет, записи не
 * читаются или игры с таким `appId` нет — `Option.none()`.
 */
export const findEgsGame = (
  config: AgentConfigValues,
  appId: number,
): Option.Option<EgsGame> => {
  const root = egsGamesDir(config);
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return Option.none();
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const record = readAppRecord(join(root, entry.name, EGS_APP_FILE));
    if (record !== undefined && record.appId === appId)
      return Option.some({
        dir: join(root, entry.name),
        appName: record.appName,
        version: record.version,
      });
  }
  return Option.none();
};

/** События вывода `cg-egs-install`/Legendary, которые разбирает агент. */
export type LegendaryEvent =
  | { readonly _tag: "Size"; readonly downloadBytes: number }
  | { readonly _tag: "Progress"; readonly downloadedBytes: number }
  | {
      readonly _tag: "Done";
      readonly version: string;
      readonly sizeBytes: number;
    }
  | { readonly _tag: "LoginFailed" };

const UNIT_BYTES: Readonly<Record<string, number>> = {
  KiB: 1024,
  MiB: 1024 * 1024,
  GiB: 1024 * 1024 * 1024,
};

const SIZE_UNIT = "(KiB|MiB|GiB)";
const SIZE_LINE = new RegExp(`Download size:\\s*([\\d.]+)\\s*${SIZE_UNIT}`);
/**
 * Строка хода загрузки — настоящий Legendary 0.21.1 пишет в stderr с
 * префиксом логгера, напр. `[DLManager] INFO:  - Downloaded: 22.73 MiB,
 * Written: 40.01 MiB` (дефис, не `=` — тот у строки `Progress:`, которая
 * агенту не нужна). Регэксп не привязан к началу строки — префикс логгера
 * (`[name] LEVEL: `) пропускается сам по себе.
 */
const PROGRESS_LINE = new RegExp(
  `-\\s*Downloaded:\\s*([\\d.]+)\\s*${SIZE_UNIT}`,
);
const DONE_LINE = /^CG-EGS-DONE version=(\S+) size=(\d+)/;
const LOGIN_FAILED_LINE = /^CG-EGS-LOGIN-FAILED/;

/** `число * единица (KiB/MiB/GiB)` → байты, с округлением. */
const sizeToBytes = (value: string, unit: string) =>
  Math.round(Number(value) * (UNIT_BYTES[unit] ?? 0));

/**
 * Разбирает одну строку вывода `cg-egs-install` (Task 3): размер загрузки
 * (`Download size: 812.33 MiB`), её ход (`= Downloaded: 22.73 MiB, Written:
 * …`), успех (`CG-EGS-DONE version=<в> size=<б>`, печатает сам скрипт из
 * вывода `cg-egs-meta save`) или отказ входа (`CG-EGS-LOGIN-FAILED`). Прочие
 * строки (служебный вывод Legendary) агенту не нужны — `undefined`.
 */
export const parseLegendaryLine = (
  line: string,
): LegendaryEvent | undefined => {
  if (LOGIN_FAILED_LINE.test(line)) return { _tag: "LoginFailed" };
  const done = DONE_LINE.exec(line);
  if (done !== null)
    return { _tag: "Done", version: done[1] ?? "", sizeBytes: Number(done[2]) };
  const progress = PROGRESS_LINE.exec(line);
  if (progress !== null && progress[1] !== undefined && progress[2] !== undefined)
    return {
      _tag: "Progress",
      downloadedBytes: sizeToBytes(progress[1], progress[2]),
    };
  const size = SIZE_LINE.exec(line);
  if (size !== null && size[1] !== undefined && size[2] !== undefined)
    return { _tag: "Size", downloadBytes: sizeToBytes(size[1], size[2]) };
  return undefined;
};

/** Имя контейнера-установщика EGS-игры: `cg-i-<jobId>`. */
export const egsInstallContainerName = (jobId: string) => `cg-i-${jobId}`;

/**
 * Каталог загрузки новой EGS-игры (режим `install`, не `update`):
 * `<INSTALL_SCRATCH_DIR>/egs-<jobId>`. При `update` установщик пишет прямо в
 * `egsGameDir` — отдельного каталога загрузки нет.
 */
export const egsScratchDir = (config: AgentConfigValues, jobId: string) =>
  join(Option.getOrElse(config.installScratchDir, () => ""), `egs-${jobId}`);

/** Код обмена кладётся файлом сюда (путь внутри контейнера) — не в env. */
export const EGS_CODE_DIR = "/var/lib/cg-egs";
export const EGS_CODE_FILE = "exchange-code";

/**
 * Код обмена EGS в созданный (можно ещё не запущенный) контейнер: единое
 * место распаковки секрета — `Redacted.value` вызывается только здесь,
 * дальше код уходит прямо в тело `putArchive`, не оседая ни в env/метках
 * контейнера, ни в логе/ошибке (их видит `Installer`/`SessionSupervisor`,
 * вызывающий этот хелпер). Используют установщик (`downloadEgs`) и
 * сессия EGS-игры (`launch`) — раньше логика была продублирована в обоих.
 */
export const putExchangeCode = (
  docker: Pick<DockerClientShape, "putArchive">,
  container: string,
  code: Redacted.Redacted<string>,
) =>
  Effect.gen(function* () {
    const mtime = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    yield* docker.putArchive(
      container,
      EGS_CODE_DIR,
      singleFileTar(EGS_CODE_FILE, new TextEncoder().encode(Redacted.value(code)), {
        uid: 1000,
        gid: 1000,
        mode: 0o400,
        mtime,
      }),
    );
  });

const EGS_ENTRYPOINT = "/usr/local/bin/cg-egs-install";
const EGS_SHM_BYTES = 2 * 1024 * 1024 * 1024;
export const EGS_TMPFS_DIR = "/run/cg-legendary";

/**
 * tmpfs для Legendary (установщик и сессия EGS-игры, Task 5): каталог
 * состояния/кэша Legendary, не нужен на диске.
 */
export const EGS_LEGENDARY_TMPFS: Readonly<Record<string, string>> = {
  [EGS_TMPFS_DIR]: "mode=0700,uid=1000,size=64m",
};

/**
 * Нет роста `downloadedBytes` столько — загрузка Legendary считается
 * зависшей: одна попытка прервать на окно (`docker exec` SIGINT).
 */
export const EGS_STALL_AFTER = Duration.minutes(5);

/** Прерывает зависшую загрузку/обновление Legendary (SIGINT — сам решает, что делать дальше). */
export const EGS_STALL_KILL_CMD: ReadonlyArray<string> = [
  "pkill",
  "-INT",
  "-f",
  "legendary (install|update)",
];

/**
 * Контейнер-установщик EGS-игры: образ сессии без GPU (`helperSpec`), но с
 * настоящей сетью (Legendary качает из интернета — не `"none"`, как у
 * помощников) и меткой установки `cg.install=<jobId>` (не `cg.helper`), а
 * также меткой `cg.app=<appId>` (как у сессии) — по ней `PrefixTemplate`
 * видит, что игра занята установкой/обновлением, и не трогает её шаблон.
 * `install` — бинд свежего каталога scratch в `/install`; `update` — бинд
 * самой установленной игры в `/install/<appName>` (Legendary обновит её на
 * месте). Код обмена не передаётся: он секрет и кладётся отдельно
 * `putExchangeCode` (вызывающий код), в env его нет.
 */
export const egsInstallSpec = (
  config: AgentConfigValues,
  job: {
    readonly jobId: string;
    readonly appId: number;
    readonly appName: string;
    readonly update: boolean;
  },
): ContainerSpec => ({
  ...helperSpec(config, {
    name: egsInstallContainerName(job.jobId),
    kind: "egs-install",
    user: "1000",
    entrypoint: [EGS_ENTRYPOINT],
    env: {
      CG_EGS_APP: job.appName,
      CG_EGS_MODE: job.update ? "update" : "install",
    },
    tmpfs: EGS_LEGENDARY_TMPFS,
    binds: job.update
      ? [`${egsGameDir(config, job.appName)}:/install/${job.appName}`]
      : [`${egsScratchDir(config, job.jobId)}:/install`],
  }),
  network: config.sessionNetwork,
  labels: { [INSTALL_LABEL]: job.jobId, "cg.app": String(job.appId) },
  shmSizeBytes: EGS_SHM_BYTES,
});
