// Остановленные сессии с несохранённым профилем (`profile-unsaved`) остаются на диске: достать
// сохранения можно только из их слоёв. Каждая занимает несколько ГиБ, и без уборки они однажды
// остановили бы запуск игр у всех, поэтому при нехватке места самые старые удаляются.
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { AgentConfig, type AgentConfigValues } from "../config";
import { type FreeSpaceShape, hasFreeSpace } from "../DiskSpace";
import { DockerClient } from "../DockerClient";
import { isValidId } from "../ids";
import { cleanup, sessionLayers } from "../Overlay";
import { containerName } from "./specs";

/** Файл в `<SCRATCH_DIR>/<id>`: контейнер остановлен, и никакая сессия его уже не ведёт. */
const KEPT_MARKER = "profile-unsaved";

const markerOf = (config: AgentConfigValues, sessionId: string) =>
  join(config.scratchDir, sessionId, KEPT_MARKER);

/** Повторная метка (при старте агента) не делает сессию новее. */
export const markKept = (config: AgentConfigValues, sessionId: string) =>
  Effect.try(() =>
    writeFileSync(markerOf(config, sessionId), "", { flag: "wx" }),
  ).pipe(Effect.ignore);

/** От старых к новым. */
const keptSessions = (config: AgentConfigValues): ReadonlyArray<string> => {
  const found: Array<{ readonly id: string; readonly at: number }> = [];
  try {
    for (const id of readdirSync(config.scratchDir)) {
      if (!isValidId(id)) continue;
      const marker = statSync(markerOf(config, id), { throwIfNoEntry: false });
      if (marker !== undefined) found.push({ id, at: marker.mtimeMs });
    }
  } catch {
    return [];
  }
  return found.sort((a, b) => a.at - b.at).map(({ id }) => id);
};

const drop = (sessionId: string) =>
  Effect.gen(function* () {
    const config = yield* AgentConfig;
    const docker = yield* DockerClient;
    const name = containerName(sessionId);
    // Запущен вручную — из него сейчас достают сохранения.
    if ((yield* docker.inspect(name))?.running === true) return;
    yield* docker.remove(name);
    yield* cleanup(sessionLayers(config, sessionId));
    yield* Effect.logError("Removed an unsaved session to free disk space", {
      sessionId,
    });
  }).pipe(
    Effect.catchTag(["DockerError", "OverlayError"], (error) =>
      Effect.logWarning("Removing an unsaved session failed", {
        sessionId,
        error: error.message,
      }),
    ),
  );

const sameDisk = (a: string, b: string) => {
  try {
    return statSync(a).dev === statSync(b).dev;
  } catch {
    return false;
  }
};

/**
 * Место в `dir` есть или нашлось после удаления несохранённых сессий. На диске библиотеки их слоёв
 * может не быть: там удаление ничего не освободит, а сохранения пропадут.
 */
export const makeRoom = (
  freeSpace: FreeSpaceShape,
  dir: string,
): Effect.Effect<boolean, never, AgentConfig | DockerClient> =>
  Effect.gen(function* () {
    const config = yield* AgentConfig;
    const enough = hasFreeSpace(freeSpace, dir, config.minFreeGb);
    if (yield* enough) return true;
    if (!sameDisk(dir, config.scratchDir)) return false;
    for (const sessionId of keptSessions(config)) {
      yield* drop(sessionId);
      if (yield* enough) return true;
    }
    return false;
  });
