import { readdirSync } from "node:fs";
import { join } from "node:path";
import { Effect, Option } from "effect";
import type { AgentConfigValues } from "../config";
import type { DockerClientShape } from "../DockerClient";
import { isValidId } from "../ids";
import {
  holdName,
  INSTALL_CLIENT_DIR,
  installLayers,
  type Overlays,
} from "../Overlay";
import { INSTALL_LABEL } from "./common";
import { isMissing } from "./disk";

export interface ReconcileDeps {
  readonly config: AgentConfigValues;
  readonly docker: DockerClientShape;
  readonly cleanupLogged: (overlays: Overlays) => Effect.Effect<void>;
}

/**
 * Установки прошлого запуска не продолжаются: оркестратор пометит их failed по
 * `installs`. Каталоги сессий `<SCRATCH_DIR>/<id>` не трогаются.
 *
 * Scratch EGS `<INSTALL_SCRATCH_DIR>/egs-<jobId>` убирается тем же путём: имя
 * проходит `isValidId`, а несуществующие overlay-тома для него дают допустимый 404.
 * Метка `cg.install` у EGS — голый `jobId`, префикс `egs-` есть только у каталога.
 */
export const makeReconcile = ({
  config,
  docker,
  cleanupLogged,
}: ReconcileDeps) =>
  Effect.gen(function* () {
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
