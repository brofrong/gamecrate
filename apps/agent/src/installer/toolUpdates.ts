// Рантайм Proton (Steam Linux Runtime 4) и общие redist анонимный steamcmd не отдаёт, а
// библиотеку установка не обновляет: без этих копий Steam обновлял бы их в каждой сессии с Proton
// прямо перед игрой. Берутся только из контейнера установщика: в нём не запускаются игры, и
// подменить файлы, которые увидят остальные игроки, некому.
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Duration, Effect } from "effect";
import { AgentConfig, type AgentConfigValues } from "../config";
import { DockerClient } from "../DockerClient";
import { STEAMAPPS_DIR } from "../Overlay";
import {
  COPIED_TOOLS,
  installedDepots,
  isNewerTool,
  newestCopy,
} from "../SteamTools";
import { isInstallDir, parseAppManifest } from "../steam/vdf";
import { keptToolsDir } from "../toolsSlots";

/** Каталог в `steamapps` контейнера, он же — в upper. */
const COPY_DIR = ".cg-runtime";
const COPY_TIMEOUT = Duration.minutes(3);

const COPY_SCRIPT = `set -e
cd "$1"
mkdir -p "$4/common"
rm -rf "$4/common/$3" "$4/appmanifest_$2.acf"
cp -a "common/$3" "$4/common/$3"
cp "appmanifest_$2.acf" "$4/"`;

export interface ToolUpdate {
  readonly appId: number;
  readonly dirName: string;
}

const copyTool = (container: string, appId: number) =>
  Effect.gen(function* () {
    const config = yield* AgentConfig;
    const docker = yield* DockerClient;
    // Этого ещё нет на сервере — установка перенесёт его в библиотеку сама.
    const present = newestCopy(config, appId);
    if (present === undefined) return undefined;
    const manifest = `${STEAMAPPS_DIR}/appmanifest_${appId}.acf`;
    const read = yield* docker.exec(container, ["cat", manifest]);
    const fields =
      read.exitCode === 0 ? parseAppManifest(read.stdout) : undefined;
    if (
      fields?.StateFlags !== "4" ||
      !isInstallDir(fields.installdir) ||
      !isNewerTool(
        {
          buildId: fields.buildid ?? "",
          depots: installedDepots(read.stdout),
        },
        present,
      )
    )
      return undefined;
    const copied = yield* docker.exec(
      container,
      [
        "sh",
        "-c",
        COPY_SCRIPT,
        "copy",
        STEAMAPPS_DIR,
        String(appId),
        fields.installdir,
        COPY_DIR,
      ],
      { timeout: COPY_TIMEOUT },
    );
    if (copied.exitCode === 0)
      return { appId, dirName: fields.installdir } satisfies ToolUpdate;
    yield* Effect.logWarning("Copying an updated Steam tool failed", {
      container,
      appId,
      exitCode: copied.exitCode,
    });
    return undefined;
  }).pipe(
    Effect.catchTag("DockerError", (error) =>
      Effect.logWarning("Copying an updated Steam tool failed", {
        container,
        appId,
        error: error.message,
      }).pipe(Effect.as(undefined)),
    ),
  );

/**
 * Копируется целиком, пока overlay смонтирован: в upper лежат только изменённые файлы. Никогда
 * не падает: без копии игра всё равно установлена.
 */
export const copyToolUpdates = (
  container: string,
): Effect.Effect<
  ReadonlyArray<ToolUpdate>,
  never,
  AgentConfig | DockerClient
> =>
  Effect.forEach(COPIED_TOOLS, (appId) => copyTool(container, appId)).pipe(
    Effect.map((updates) => updates.filter((update) => update !== undefined)),
  );

/** После размонтирования и `syncApps`: в слот их скопирует `refreshTools`. */
export const keepToolUpdates = (
  config: AgentConfigValues,
  upper: string,
  updates: ReadonlyArray<ToolUpdate>,
) =>
  Effect.try(() => {
    const target = keptToolsDir(config);
    if (target === undefined) return;
    mkdirSync(join(target, "common"), { recursive: true });
    for (const { appId, dirName } of updates) {
      const manifest = `appmanifest_${appId}.acf`;
      const dir = join("common", dirName);
      // Манифест уходит первым и возвращается последним: без него копии «нет».
      rmSync(join(target, manifest), { force: true });
      rmSync(join(target, dir), { recursive: true, force: true });
      renameSync(join(upper, COPY_DIR, dir), join(target, dir));
      renameSync(join(upper, COPY_DIR, manifest), join(target, manifest));
    }
  }).pipe(
    Effect.andThen(
      Effect.logInfo("Steam tool updates kept", {
        apps: updates.map(({ appId }) => appId),
      }),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Keeping Steam tool updates failed", {
        error: String(error.cause),
      }),
    ),
  );
