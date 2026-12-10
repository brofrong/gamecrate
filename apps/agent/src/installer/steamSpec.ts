// Чистая часть установки Steam: контейнер установщика, пути и заготовка
// манифеста, ход общих компонентов по выводу манифестов.
import type { AgentConfigValues } from "../config";
import type { ContainerSpec } from "../DockerClient";
import { installLayers, mountsFor, STEAMAPPS_DIR } from "../Overlay";
import { desktopSpec, USER_LABEL } from "../SessionSupervisor";
import { count, INSTALL_LABEL, type InstallGame } from "./common";

export const installContainerName = (jobId: string) => `cg-install-${jobId}`;

export const manifestName = (appId: number) => `appmanifest_${appId}.acf`;
/** Манифест игры в контейнере установщика. */
export const manifestPath = (appId: number) =>
  `${STEAMAPPS_DIR}/${manifestName(appId)}`;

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
