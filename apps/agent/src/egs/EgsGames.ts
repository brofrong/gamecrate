// EGS-игры ставит Legendary в образе сессии с `CG_EGS_MODE` (Steam не трогается).
// Контракт вывода — images/session/cg-egs-install и cg-egs-meta.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Clock, Duration, Effect, Option, Redacted } from "effect";
import type { AgentConfigValues } from "../config";
import type { ContainerSpec, DockerClientShape } from "../DockerClient";
import { helperSpec } from "../Helper";
import { INSTALL_LABEL } from "../installer/common";
import { singleFileTar } from "../profile/codec";

export const egsGamesDir = (config: AgentConfigValues) =>
  join(config.libraryDir, "steamapps", "egs");

export const egsGameDir = (config: AgentConfigValues, appName: string) =>
  join(egsGamesDir(config), appName);

/**
 * Запись агента `{ appId, appName, version }` рядом с метаданными Legendary
 * (`.cg-egs/`, их пишет `cg-egs-meta save`): Legendary знает игру только по
 * `appName`, а `DeleteGame`/`findEgsGame` ищут по `appId`.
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
  return {
    appId: record.appId,
    appName: record.appName,
    version: record.version,
  };
};

/** Полный перебор каталогов не дорог: EGS-игр на сервере единицы, десятки. */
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
 * Legendary 0.21.1 пишет ход в stderr с префиксом логгера:
 * `[DLManager] INFO:  - Downloaded: 22.73 MiB, Written: 40.01 MiB` (дефис; `=` у
 * ненужной строки `Progress:`), поэтому регэксп не привязан к началу строки.
 */
const PROGRESS_LINE = new RegExp(
  `-\\s*Downloaded:\\s*([\\d.]+)\\s*${SIZE_UNIT}`,
);
const DONE_LINE = /^CG-EGS-DONE version=(\S+) size=(\d+)/;
const LOGIN_FAILED_LINE = /^CG-EGS-LOGIN-FAILED/;

const sizeToBytes = (value: string, unit: string) =>
  Math.round(Number(value) * (UNIT_BYTES[unit] ?? 0));

/**
 * Строки `CG-EGS-*` печатает сам `cg-egs-install` (`size` в байтах, из вывода
 * `cg-egs-meta save`); прочий вывод Legendary агенту не нужен.
 */
export const parseLegendaryLine = (
  line: string,
): LegendaryEvent | undefined => {
  if (LOGIN_FAILED_LINE.test(line)) return { _tag: "LoginFailed" };
  const done = DONE_LINE.exec(line);
  if (done !== null)
    return { _tag: "Done", version: done[1] ?? "", sizeBytes: Number(done[2]) };
  const progress = PROGRESS_LINE.exec(line);
  if (
    progress !== null &&
    progress[1] !== undefined &&
    progress[2] !== undefined
  )
    return {
      _tag: "Progress",
      downloadedBytes: sizeToBytes(progress[1], progress[2]),
    };
  const size = SIZE_LINE.exec(line);
  if (size !== null && size[1] !== undefined && size[2] !== undefined)
    return { _tag: "Size", downloadBytes: sizeToBytes(size[1], size[2]) };
  return undefined;
};

export const egsInstallContainerName = (jobId: string) => `cg-i-${jobId}`;

/** Только для `install`: при `update` установщик пишет прямо в `egsGameDir`. */
export const egsScratchDir = (config: AgentConfigValues, jobId: string) =>
  join(
    Option.getOrElse(config.installScratchDir, () => ""),
    `egs-${jobId}`,
  );

/** Код обмена кладётся файлом сюда (путь внутри контейнера), а не в env. */
export const EGS_CODE_DIR = "/var/lib/cg-egs";
export const EGS_CODE_FILE = "exchange-code";

/**
 * Единственное место, где распаковывается секрет кода обмена: он уходит прямо
 * в тело `putArchive` и не попадает ни в env и метки контейнера, ни в логи и
 * ошибки. Контейнер может быть ещё не запущен.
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
      singleFileTar(
        EGS_CODE_FILE,
        new TextEncoder().encode(Redacted.value(code)),
        {
          uid: 1000,
          gid: 1000,
          mode: 0o400,
          mtime,
        },
      ),
    );
  });

const EGS_ENTRYPOINT = "/usr/local/bin/cg-egs-install";
const EGS_SHM_BYTES = 2 * 1024 * 1024 * 1024;
export const EGS_TMPFS_DIR = "/run/cg-legendary";

/** Состояние и кэш Legendary (установщик и сессия EGS-игры) не нужны на диске. */
export const EGS_LEGENDARY_TMPFS: Readonly<Record<string, string>> = {
  [EGS_TMPFS_DIR]: "mode=0700,uid=1000,size=64m",
};

/**
 * Без роста `downloadedBytes` столько времени загрузка считается зависшей:
 * одна попытка прервать её на окно (SIGINT через `docker exec`).
 */
export const EGS_STALL_AFTER = Duration.minutes(5);

/** SIGINT, а не kill: Legendary сам решает, что делать дальше. */
export const EGS_STALL_KILL_CMD: ReadonlyArray<string> = [
  "pkill",
  "-INT",
  "-f",
  "legendary (install|update)",
];

/**
 * Сеть настоящая, а не `"none"`, как у помощников: Legendary качает из
 * интернета. По метке `cg.app` `PrefixTemplate` видит, что игра занята
 * установкой, и не трогает её шаблон. `update` биндит саму игру: Legendary
 * обновляет её на месте. Код обмена — секрет, его кладёт `putExchangeCode`.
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
